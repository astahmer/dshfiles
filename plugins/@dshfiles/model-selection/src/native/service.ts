/**
 * ModelDirectoryResolver (`ctx.modelDirectories`): the root owner of per-session
 * {@link ModelDirectory} instances. Both selection entries (the /model popup
 * and the composer model seat) resolve their session's directory through
 * this service, which is what makes the dual entry one shared state.
 *
 * Per-session storage follows the client service pattern (InputTriggerService /
 * CommandUiRuntime): a lazy service-internal map whose entry is deleted by the
 * owning scope's disposer. The host `dsh-scope` ScopedLayers registry does
 * does not belong here: it derives scope from the host carrier mechanism
 * (object-keyed), while client scopes tag contexts with branded SessionId
 * strings, and it models global+shadow named registries — this is a
 * per-session singleton with no global layer to merge.
 */
import type {} from '@deepseek-ai/dsh-client-product-analytics/client'
import type {} from '@deepseek-ai/dsh-token-meter/client'
import type {} from '@dshfiles/session-controller/draft-client'
import { Service } from '@deepseek-ai/cordis'
import { appDialogs, createRegisteredApiClient } from '@dshfiles/dshx/client'
import { Option } from 'effect'
import * as Schema from 'effect/Schema'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionBinding } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ModelSelection } from '@deepseek-ai/dsh-api-session-controller/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { WeakMapWithValues } from '@deepseek-ai/dsh-util-values'
import { ModelCatalogDirectory } from './catalog.ts'
import { ModelDirectory, type HandoffChoice, type HandoffQuestion } from './directory.ts'

/** Live mutable state in one holder (service methods run behind the caller-ctx tracker). */
interface LiveState {
  /** Directories keyed by Client binding, removed by their scope disposer. */
  readonly directories: WeakMapWithValues<SessionBinding, ModelDirectory>
}

const contextWindowSchema = Schema.NullOr(Schema.Int.check(Schema.isGreaterThan(0)))

/** The part of the Client `connection` service read here; its Context property is only typed on the Host side. */
interface ConnectionGenerationView {
  readonly interactions: string
  readonly generation: { getSnapshot(): unknown }
}
const connectionGenerationSchema = Schema.declare<ConnectionGenerationView>(
  (value): value is ConnectionGenerationView =>
    typeof value === 'object' && value !== null
    && 'interactions' in value && typeof value.interactions === 'string'
    && 'generation' in value && typeof value.generation === 'object' && value.generation !== null
    && 'getSnapshot' in value.generation && typeof value.generation.getSnapshot === 'function',
)

/**
 * Whether Host change events already reach this page. The gateway starts the connection after every boot row loaded,
 * so a boot-time plugin sees no generation yet; without a live event stream (`interactions: 'none'`) none ever comes.
 */
const isConnected = (ctx: Context): boolean => {
  const connection = Schema.decodeUnknownOption(connectionGenerationSchema)(ctx.get('connection'))
  if (Option.isNone(connection)) return true
  return connection.value.interactions === 'none' || connection.value.generation.getSnapshot() !== undefined
}

const tokens = (count: number): string =>
  count >= 1_000_000 ? `${String(Number((count / 1_000_000).toFixed(1)))}M` : `${String(Math.round(count / 1_000))}k`

/** Asks in the app's dialog; Escape and an outside click cancel, so a stray dismissal never compacts. */
const askHandoff = async (question: HandoffQuestion): Promise<HandoffChoice> => {
  const overflows = question.projectedTokens > question.targetContextWindow
  const answer = await appDialogs.decide({
    title: `Compact before switching to ${question.targetName}?`,
    description: [
      `This thread holds about ${tokens(question.projectedTokens)} tokens; ${question.targetName} fits ${tokens(question.targetContextWindow)}.`,
      `Compacting now lets ${question.currentName} summarize the older turns. It can't be undone.`,
      overflows
        ? `Switch only leaves that to ${question.targetName}, which can't read the whole thread.`
        : 'Switch only leaves it to the next message.',
    ].join(' '),
    confirm: 'Compact and switch',
    alternative: 'Switch only',
  })
  return answer === 'confirm' ? 'compact' : answer === 'alternative' ? 'switch' : 'cancel'
}

/** The `ctx.modelDirectories` session model-selection service. */
export class ModelDirectoryResolver extends Service {
  static inject = ['sessions', 'sessionDrafts', 'remote', 'remote.session', 'remote.commands']

  private readonly live: LiveState = { directories: new WeakMapWithValues() }
  private readonly catalog: ModelCatalogDirectory
  private readonly handoff: ReturnType<typeof createRegisteredApiClient>

  /**
   * @param ctx - owning root context (the service registers itself as `models`).
   */
  constructor(ctx: Context) {
    super(ctx, 'modelDirectories')
    this.handoff = createRegisteredApiClient(ctx, {
      owner: '@dshfiles/model-effort-picker',
      id: 'model-handoff',
      version: 1,
      methods: ['contextWindow'],
    })
    this.catalog = new ModelCatalogDirectory(ctx, isConnected(ctx))
    void this.catalog.load().catch(() => { /* selectors expose the shared error */ })
    ctx.on('connection/reset', () => {
      this.catalog.connectionReset()
      for (const directory of this.live.directories.values) directory.resetConnected()
    })
    ctx.remote.$on('llm/adapters-updated', () => { this.catalog.scheduleRefresh() })
    ctx.remote.$on('llm/models-updated', () => { this.catalog.scheduleRefresh() })
    ctx.remote.$on('settings/document-updated', () => { this.catalog.scheduleRefresh() })
    ctx.remote.$on('credentials/record-updated', () => { this.catalog.scheduleRefresh() })
    ctx.remote.$on('credentials/reference-updated', () => { this.catalog.scheduleRefresh() })
  }

  /**
   * Resolve the per-session shared directory (lazy; the scope disposer
   * removes and disposes it). Unknown sessions fail loud.
   * @param sessionId - the owning session.
   * @returns the resident directory both entries share.
   */
  private async resolveContextWindow(route: Pick<ModelSelection, 'provider' | 'model'>): Promise<number | null> {
    const contextWindow = this.handoff.safe.contextWindow
    if (contextWindow === undefined) return null
    const result = await contextWindow(route)
    if (!result.ok) return null
    const decoded = Schema.decodeUnknownOption(contextWindowSchema)(result.value)
    return Option.getOrNull(decoded)
  }

  directoryFor(sessionId: SessionId): ModelDirectory {
    const { live } = this
    const sessions = this.ctx.sessions
    const actx = sessions.scope(sessionId)
    if (actx === undefined) throw new Error(`ui-model-selection: session "${String(sessionId)}" resolved no scope`)
    const binding = sessions.binding(sessionId)
    if (binding === undefined) throw new Error(`ui-model-selection: session "${String(sessionId)}" resolved no binding`)
    const existing = live.directories.get(binding)
    if (existing !== undefined) return existing
    const directory = new ModelDirectory(
      this.ctx.remote.session,
      sessionId,
      () => sessions.subagentAddress(sessionId) === undefined,
      this.catalog,
      binding.session.projections.faceOf('modelSelection'),
      binding.session.projections.faceOf('contextPressure'),
      () => binding.session.getSnapshot().blank,
      route => this.resolveContextWindow(route),
      async () => {
        const result = await this.ctx.remote.commands.execute(sessionId, '/compact', [])
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
        if (result.value === undefined) return false
        if (result.value.result.kind === 'error') throw new Error(result.value.result.text ?? 'Compaction failed.')
        return true
      },
      askHandoff,
      (name, attributes) => this.ctx.get('productAnalytics')?.track(name, attributes),
      this.ctx.sessionDrafts,
    )
    live.directories.set(binding, directory)
    actx.effect(() => () => {
      directory.dispose()
      live.directories.delete(binding)
    }, 'ui-model-selection: session directory')
    return directory
  }
}
