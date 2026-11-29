import { PluginApiError } from '@dshfiles/dshx/api'
import { Api, HostContext } from '@dshfiles/dshx/effect'
import { PluginStorage } from '@dshfiles/dshx/effect/plugin-storage'
import { createHostApiClient } from '@dshfiles/dshx/host'
import { type Agent, Agents, agentsApi } from '@dshfiles/agents/contract'
import { Clock, Context, Effect, Layer, Option, Schema, Semaphore } from 'effect'
import { EventSessions, PACKAGE_ID } from './delivery-sessions.js'
import { McpEventsSettingsService } from './settings.js'
import type { AgentOwner } from './store.js'

/**
 * The threads that receive an agent's standing subscriptions. One inbox thread per agent (replaced by a fresh one
 * after `inboxRolloverEvents` deliveries when set), and for `per-key` routing one thread per key. Each is created as
 * the agent (its preset, model route and title), recorded in the Agents panel, and introduced by the agent's opening
 * message on its first delivery, since stock DSH sets instructions only through a thread's first message.
 */

const NAMESPACE = '@dshfiles/mcp-events/agents'
const MAX_KEYED_THREADS = 500

const threadRefSchema = Schema.Struct({
  sessionId: Schema.String,
  startedAt: Schema.Number,
  /** Event batches delivered so far. */
  deliveries: Schema.Number,
  /** Whether the opening message (agent identity and instructions) already reached the thread. */
  introduced: Schema.Boolean,
})
type ThreadRef = typeof threadRefSchema.Type

const agentStateSchema = Schema.Struct({
  handle: Schema.String,
  inbox: Schema.NullOr(threadRefSchema),
  /** Inboxes replaced by a rollover, newest first, so the agent (and the user) can find older history. */
  previousInboxes: Schema.Array(Schema.String),
  keyed: Schema.Record(Schema.String, threadRefSchema),
})
export type AgentInboxState = typeof agentStateSchema.Type
const decodeState = Schema.decodeUnknownOption(agentStateSchema)
const decodeNote = Schema.decodeUnknownOption(Schema.Struct({ note: Schema.String }))

/** Where one batch goes, and the opening text to put before it when the thread is new. */
export interface DeliveryTarget {
  readonly sessionId: string
  readonly intro: string | null
  /** Call after the thread accepted the batch. */
  readonly delivered: Effect.Effect<void>
}

const inboxBrief = (handle: string, previous: string | undefined): string =>
  [
    `This thread is @${handle}'s event inbox. Events from its standing MCP Events subscriptions arrive here as messages; react to them as your instructions say.`,
    'Keep this thread light: for anything that needs real work, start a separate thread or subagent and keep only its result here.',
    previous === undefined ? null : `Your previous inbox was thread ${previous}; read it if you need older context.`,
  ]
    .filter(line => line !== null)
    .join('\n')

const keyedBrief = (handle: string, key: string, keyPath: string | null): string =>
  `This thread is @${handle}'s conversation for ${keyPath ?? 'key'} = "${key}". Events with that value arrive here as messages; answer with the tools your instructions name (for a chat channel, its send tool).`

export class AgentInboxes extends Context.Service<
  AgentInboxes,
  {
    /** The thread for one batch of an agent-owned route's events (creating it when needed). */
    readonly targetFor: (owner: AgentOwner, key: string | null) => Effect.Effect<DeliveryTarget, PluginApiError>
    /** Start a fresh inbox thread for this agent at the next delivery. */
    readonly rollover: (handle: string) => Effect.Effect<AgentInboxState | null>
    readonly list: Effect.Effect<ReadonlyArray<AgentInboxState>>
    /** The agent exists and is switched on; the message says what to do otherwise. */
    readonly requireAgent: (handle: string) => Effect.Effect<Agent, PluginApiError>
    /** Every agent (empty when the Agents plugin is absent). */
    readonly choices: Effect.Effect<ReadonlyArray<{ readonly handle: string; readonly name: string; readonly enabled: boolean }>>
    /** The agent's own event note, or null when it uses the default from Settings › MCP events. */
    readonly noteOf: (handle: string) => Effect.Effect<string | null>
    /** The receiving thread's current agent override, or null for the global default. */
    readonly noteForThread: (sessionId: string) => Effect.Effect<string | null>
    readonly setNote: (handle: string, note: string | null) => Effect.Effect<void>
  }
>()('@dshfiles/mcp-events/AgentInboxes') {
  static readonly layer = Layer.effect(
    AgentInboxes,
    Effect.gen(function* () {
      const storage = yield* PluginStorage
      const host = yield* HostContext
      const sessions = yield* EventSessions
      const settingsService = yield* McpEventsSettingsService
      const agents = Api.client({ contract: agentsApi, api: createHostApiClient(host.ctx, agentsApi, PACKAGE_ID) })
      const lock = yield* Semaphore.make(1)

      const read = (handle: string) =>
        storage.get(`agent/${handle}`).pipe(
          Effect.map(entry => Option.getOrUndefined(Option.flatMap(entry, value => decodeState(value.value)))),
          Effect.orElseSucceed(() => undefined),
        )
      const write = (state: AgentInboxState) => storage.set(`agent/${state.handle}`, state).pipe(Effect.ignore)
      const empty = (handle: string): AgentInboxState => ({ handle, inbox: null, previousInboxes: [], keyed: {} })

      const requireAgent = Effect.fn('mcp events agent lookup')(function* (handle: string) {
        const found = yield* agents.get({ handle }).pipe(
          Effect.mapError(
            () =>
              new PluginApiError(`Could not read agent @${handle}: the Agents plugin did not answer. Check that @dshfiles/agents is installed.`, {
                code: 'mcp-events-agents-unavailable',
              }),
          ),
        )
        if (found.agent === null)
          return yield* Effect.fail(
            new PluginApiError(`No agent @${handle}. Create it in Agents, or pick an existing handle (agents_list).`, { code: 'mcp-events-agent-unknown' }),
          )
        if (!found.agent.enabled)
          return yield* Effect.fail(
            new PluginApiError(`Agent @${handle} is switched off. Turn it on in Agents, then retry.`, { code: 'mcp-events-agent-disabled' }),
          )
        return found.agent
      })

      /** A new thread started as the agent: its preset, pinned route and a recognizable title, recorded in Agents. */
      const createThread = Effect.fn('mcp events agent thread create')(function* (agent: Agent, title: string) {
        const route = agent.route
        const created = yield* sessions
          .create({
            title,
            agentPreset: agent.preset ?? undefined,
            model:
              route === null
                ? undefined
                : route.reasoningEffort === undefined
                  ? { provider: route.provider, model: route.model }
                  : { provider: route.provider, model: route.model, reasoningEffort: route.reasoningEffort },
          })
          .pipe(
            Effect.mapError(
              error =>
                new PluginApiError(`Could not start a thread for @${agent.handle}: ${error instanceof Error ? error.message : String(error)}`.slice(0, 400), {
                  code: 'mcp-events-agent-thread',
                }),
            ),
          )
        yield* agents.recordUse({ handle: agent.handle, thread: { sessionId: created.sessionId, title } }).pipe(Effect.ignore)
        yield* agents.recordThreadAgent({ sessionId: created.sessionId, handle: agent.handle }).pipe(Effect.ignore)
        const now = yield* Clock.currentTimeMillis
        return { sessionId: created.sessionId, startedAt: now, deliveries: 0, introduced: false } satisfies ThreadRef
      })

      const targetFor = Effect.fn('mcp events agent target')(function* (owner: AgentOwner, key: string | null) {
        return yield* lock.withPermits(1)(
          Effect.gen(function* () {
            const state = (yield* read(owner.handle)) ?? empty(owner.handle)
            const agent = yield* requireAgent(owner.handle)
            const keyed = owner.routing === 'per-key' && key !== null
            const rolloverAfter = (yield* settingsService.get).inboxRolloverEvents
            let ref: ThreadRef | null = keyed ? (state.keyed[key] ?? null) : state.inbox
            let next = state
            let brief: string
            if (keyed) brief = keyedBrief(owner.handle, key, owner.keyPath)
            else brief = inboxBrief(owner.handle, state.previousInboxes[0])
            if (!keyed && ref !== null && rolloverAfter > 0 && ref.deliveries >= rolloverAfter) {
              next = { ...next, inbox: null, previousInboxes: [ref.sessionId, ...next.previousInboxes].slice(0, 20) }
              brief = inboxBrief(owner.handle, ref.sessionId)
              ref = null
            }
            if (ref === null) {
              ref = yield* createThread(agent, keyed ? `@${owner.handle} · ${key}` : `@${owner.handle} inbox`)
              if (keyed) {
                const entries = Object.entries({ ...next.keyed, [key]: ref })
                  .sort(([, left], [, right]) => right.startedAt - left.startedAt)
                  .slice(0, MAX_KEYED_THREADS)
                next = { ...next, keyed: Object.fromEntries(entries) }
              } else next = { ...next, inbox: ref }
              yield* write(next)
            }
            // oxlint-disable-next-line antislop/no-passthrough-variable -- a const snapshot of the reassigned `ref` for the closure below.
            const chosen = ref
            const intro = chosen.introduced ? null : Agents.introducedMessage({ agent, text: brief })
            const delivered = lock.withPermits(1)(
              Effect.gen(function* () {
                const latest = (yield* read(owner.handle)) ?? next
                const bump = (value: ThreadRef): ThreadRef =>
                  value.sessionId === chosen.sessionId ? { ...value, deliveries: value.deliveries + 1, introduced: true } : value
                yield* write({
                  ...latest,
                  inbox: latest.inbox === null ? null : bump(latest.inbox),
                  keyed: Object.fromEntries(Object.entries(latest.keyed).map(([name, value]) => [name, bump(value)])),
                })
              }),
            )
            return { sessionId: chosen.sessionId, intro, delivered } satisfies DeliveryTarget
          }),
        )
      })

      const rollover = Effect.fn('mcp events agent rollover')(function* (handle: string) {
        return yield* lock.withPermits(1)(
          Effect.gen(function* () {
            const state = yield* read(handle)
            if (state === undefined || state.inbox === null) return state ?? null
            const next: AgentInboxState = { ...state, inbox: null, previousInboxes: [state.inbox.sessionId, ...state.previousInboxes].slice(0, 20) }
            yield* write(next)
            return next
          }),
        )
      })

      const list = Effect.gen(function* () {
        const values: AgentInboxState[] = []
        let cursor: string | undefined
        for (;;) {
          const page = yield* storage.list(cursor === undefined ? { prefix: 'agent/', limit: 200 } : { prefix: 'agent/', limit: 200, cursor })
          for (const entry of page.entries) values.push(...Option.toArray(decodeState(entry.value)))
          if (page.cursor === null) return values
          cursor = page.cursor
        }
      }).pipe(Effect.orElseSucceed((): ReadonlyArray<AgentInboxState> => []))

      const choices = agents.list(undefined).pipe(
        Effect.map(snapshot => snapshot.agents.map(agent => ({ handle: agent.handle, name: agent.name, enabled: agent.enabled }))),
        Effect.orElseSucceed((): ReadonlyArray<{ readonly handle: string; readonly name: string; readonly enabled: boolean }> => []),
      )

      const noteOf = (handle: string) =>
        storage.get(`note/${handle}`).pipe(
          Effect.map(entry => Option.getOrNull(Option.flatMap(entry, value => decodeNote(value.value)))),
          Effect.map(stored => stored?.note ?? null),
          Effect.orElseSucceed((): string | null => null),
        )
      const setNote = (handle: string, note: string | null) =>
        (note === null ? storage.delete(`note/${handle}`) : storage.set(`note/${handle}`, { note })).pipe(Effect.ignore)

      const noteForThread = (sessionId: string) =>
        agents.threadAccess({ sessionId }).pipe(
          Effect.flatMap(view => noteOf(view.agent.handle)),
          Effect.orElseSucceed((): string | null => null),
        )

      return AgentInboxes.of({ targetFor, rollover, list, requireAgent, choices, noteOf, noteForThread, setNote })
    }),
  ).pipe(Layer.provide(PluginStorage.layerFor(NAMESPACE)))
}
