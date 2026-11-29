/** Client catalog and source-labelled ownership of exact Session generations. */
import type { Context, Fiber } from '@deepseek-ai/cordis'
import type { SubagentAddress } from '@deepseek-ai/dsh-subagent/client'
import { SessionSeq, type SessionId } from '@deepseek-ai/dsh-session/types'
import { workspaceTitleOf } from '@deepseek-ai/dsh-util-workspace-path'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-agent-preset-registry/remote'
import { SESSION_SEARCH_RESULT_LIMIT } from '../../types.ts'
import type { SessionProjectionSummaryValues } from '@deepseek-ai/dsh-session-projection/types'
import {
  createSnapshotStore, notifySubscribers, type ObservableSnapshot, type SnapshotStore,
} from '@deepseek-ai/dsh-client-store'
import type { RemoteFailure, RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { SessionEventSource } from '../contract/events.ts'
import type { SessionFace } from '../contract/session.ts'
import type {
  AgentContext, ISessions, SessionCreateHandle, SessionReference, SessionRetainInfo, SessionRetainOptions, SessionTarget,
} from '../contract/sessions.ts'
import type { SessionReferenceSource } from '../index.ts'
import { createScope, scopeIdentityOf, scopeOf as scopeTagOf } from '../scope.ts'
import { SessionManager } from './manager.ts'
import { shareListSnapshot } from './share-record.ts'
import type { SessionRemotes } from './remotes.ts'
import type { SessionListPhase, SessionSearchResultItem, SessionProjectionSnapshot } from './manager.ts'
import type { Session } from './session.ts'
import type { SessionListEntry } from './lineage.ts'
import { ClientSessionDrafts } from '../../../draft-state.ts'

/** Session list row projected from the host list RPC plus live stream increments. */
export interface SessionSummary {
  id: SessionId
  /** Latest durable log-backed title, absent until the host projects one. */
  title?: string
  /** Human-facing label: durable title, project basename, then session id. */
  displayTitle: string
  createdAt?: number
  cwd?: string
  parentId?: SessionId
  /** Coarse durable origin for navigation filtering; not a continuation capability. */
  origin?: 'subagent'
  /** Format classification supplied by the Host list, when available. */
  formatStatus?: SessionListEntry['formatStatus']
  /** Provenance of a mirrored row; never inferred from its title or id alone. */
  mirroredRuntimeId?: string
  /** Host running state for `ids` members; a display fallback for other rows. */
  running: boolean
  /** Local ownership counts; Host metadata refreshes cannot overwrite them. */
  readonly retainedBy: SessionRetainInfo['retainedBy']
  /**
   * New Session presentation and reuse eligibility, derived from the Host
   * summary, `sessionListMetadata`, and client acceptance/running observations.
   * New Session and Workspace reconnection may reuse a blank in the same workspace. Filtering
   * stays with the consumer: the store carries every row, while the Workspace
   * browser shows only the selected blank entry.
   */
  blank: boolean
  updatedAt: number
  /**
   * The row's summary projection values retained by the object layer, never the
   * full projection set. A connected Session's store may hold more values from
   * its control/follow baseline; those are outside the list contract.
   */
  projectionValues?: Readonly<Partial<SessionProjectionSummaryValues>>
}

/** Catalog metadata and local source counts; catalog membership owns no Client generation. */
export interface SessionListState {
  /** Host list order; every id has a matching byId row in the same snapshot. */
  ids: SessionId[]
  /** Host/catalog rows plus retained subagent fallbacks; only `ids` expresses Host-list membership. */
  byId: Record<SessionId, SessionSummary>
  /** Arrival lifecycle projected 1:1 from the manager snapshot (see SessionListPhase): empty-with-ready means "truly no sessions". */
  phase: SessionListPhase
  /** Shared projection values and explicit-read state, including unopened Sessions. */
  projectionsBySession: Readonly<Record<SessionId, SessionProjectionSnapshot>>
}

/** Structured session-create failure. */
export class SessionCreateError extends Error {
  override readonly name = 'SessionCreateError'

  /**
   * @param rpcError - Host business or folded transport error.
   * @param requestedSessionId - caller-preallocated id used for later stream/list reconciliation.
   */
  constructor(
    readonly rpcError: RemoteFailure,
    readonly requestedSessionId: SessionId | undefined,
  ) {
    super(`session create failed: ${rpcError.code}: ${rpcError.message}`)
  }
}

/** Structured session-fork failure. */
export class SessionForkError extends Error {
  override readonly name = 'SessionForkError'

  /**
   * @param rpcError - Host business or folded transport error.
   * @param sourceSessionId - the session the fork was cut from.
   */
  constructor(
    readonly rpcError: RemoteFailure,
    readonly sourceSessionId: SessionId,
  ) {
    super(`session fork failed: ${rpcError.code}: ${rpcError.message}`)
  }
}

/** Identity-stable logical binding for one materialized Client Session. */
export interface SessionBinding {
  readonly sessionId: SessionId
  /** The outward session face only — feature code never sees the concrete class. */
  readonly session: SessionFace
  /** Contiguous event window reserved for Conversation assembly. */
  readonly eventSource: SessionEventSource
  readonly ctx: AgentContext
}

// Scope primitives live in ../scope.ts (the client mirror of host
// dsh-scope, keyed by Agent identity); re-exported here so existing
// consumers keep their import site.
export { scopeOf } from '../scope.ts'

/**
 * Display title projection: durable title, project directory basename, then
 * the raw id.
 */
function displayTitleOf(title: string | undefined, cwd: string | undefined, id: SessionId): string {
  if (title !== undefined) return title
  if (cwd !== undefined && cwd !== '') {
    const base = workspaceTitleOf(cwd)
    if (base !== '') return base
  }
  return id
}

/**
 * Increment the fork number until the candidate is not taken.
 * @param title - source session's durable title.
 * @param taken - durable titles of Host-listed sessions.
 * @returns the title assigned to the fork child.
 */
function increasedForkTitle(title: string, taken: ReadonlySet<string>): string {
  let next = incrementedTitle(title)
  while (taken.has(next)) next = incrementedTitle(next)
  return next
}

/**
 * Increment a trailing fork number while preserving its half-width or
 * full-width parentheses; an unnumbered title starts with ` (1)`.
 * @param title - title to increment.
 * @returns the title with the next fork number.
 */
function incrementedTitle(title: string): string {
  const ascii = /^(.*?)\((\d+)\)$/u.exec(title)
  if (ascii?.[1] !== undefined && ascii[2] !== undefined) {
    return `${ascii[1]}(${BigInt(ascii[2]) + 1n})`
  }
  const fullWidth = /^(.*?)（(\d+)）$/u.exec(title)
  if (fullWidth?.[1] !== undefined && fullWidth[2] !== undefined) {
    return `${fullWidth[1]}（${BigInt(fullWidth[2]) + 1n}）`
  }
  return `${title} (1)`
}

/** Source labels are dictionary keys, including names also present on Object.prototype. */
function freezeRetainedBy(counts: Partial<Record<SessionReferenceSource, number>>): SessionRetainInfo['retainedBy'] {
  Object.setPrototypeOf(counts, null)
  return Object.freeze(counts)
}

const EMPTY_RETAIN_INFO: SessionRetainInfo = Object.freeze({ referenceCount: 0, retainedBy: freezeRetainedBy({}) })

interface ScopeRecord {
  fiber: Fiber
  ctx: AgentContext
  binding: SessionBinding
  session: Session
  retention: SessionRetainInfo
  live: boolean
}

interface RetentionObserver {
  readonly source: ObservableSnapshot<SessionRetainInfo>
  readonly listeners: Set<() => void>
  published: SessionRetainInfo
}

/** A cancelled waiter releases only its own reference, not the shared opening. */
async function waitForOpen(opening: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (signal === undefined) return opening
  const aborted = Promise.withResolvers<never>()
  const onAbort = (): void => { aborted.reject(signal.reason) }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    if (signal.aborted) onAbort()
    await Promise.race([opening, aborted.promise])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

class ClientSessionReference implements SessionReference {
  private readonly released = new AbortController()
  private readonly readiness = Promise.withResolvers<SessionBinding>()
  readonly ready = this.readiness.promise

  constructor(
    readonly sessionId: SessionId,
    private record: ScopeRecord | undefined,
    private releaseReference: (() => void) | undefined,
  ) {
    void this.ready.catch(() => {})
  }

  get binding(): SessionBinding {
    if (this.record === undefined || !this.record.live) throw new Error(`Session reference "${this.sessionId}" is released`)
    return this.record.binding
  }

  /** Local presentation is synchronously binding-ready, including same-turn replacement. */
  attachBinding(signal?: AbortSignal): void {
    signal?.throwIfAborted()
    this.readiness.resolve(this.binding)
  }

  attachOpening(opening: Promise<void>, signal?: AbortSignal): void {
    const waitSignal = signal === undefined
      ? this.released.signal
      : AbortSignal.any([this.released.signal, signal])
    void waitForOpen(opening, waitSignal).then(
      () => {
        try {
          waitSignal.throwIfAborted()
          this.readiness.resolve(this.binding)
        } catch (error: unknown) {
          this.readiness.reject(error)
        }
      },
      (error: unknown) => { this.readiness.reject(error) },
    )
  }

  release(): void {
    const reason = new Error(`Session reference "${this.sessionId}" is released`)
    const release = this.releaseReference
    this.released.abort(reason)
    this.readiness.reject(reason)
    this.record = undefined
    this.releaseReference = undefined
    release?.()
  }

  [Symbol.dispose](): void {
    this.release()
  }
}

/** Released Session generations kept open for a quick switch back. */
const PARKED_SCOPE_LIMIT = 3

/**
 * Floor between list publishes that only move a row's activity (`projectionValues`, `updatedAt`, projection values):
 * a streaming turn changes them about once a second and every list reader pays O(rows) per publish. Structural
 * changes (rows added or removed, running, blank, title, retention, projection load state) publish immediately.
 */
const LIST_ACTIVITY_PUBLISH_INTERVAL_MS = 2_000

const ACTIVITY_ROW_FIELDS = new Set(['projectionValues', 'updatedAt'])

const onlyActivityChanged = (
  previousById: Readonly<Record<SessionId, SessionSummary>>,
  byId: Readonly<Record<SessionId, SessionSummary>>,
  previousProjections: Readonly<Record<SessionId, SessionProjectionSnapshot>>,
  projections: Readonly<Record<SessionId, SessionProjectionSnapshot>>,
): boolean => {
  if (byId !== previousById) {
    if (Object.keys(byId).length !== Object.keys(previousById).length) return false
    for (const [id, row] of Object.entries(byId) as [SessionId, SessionSummary][]) {
      const before = previousById[id]
      if (before === row) continue
      if (before === undefined) return false
      const keys = new Set([...Object.keys(before), ...Object.keys(row)])
      for (const key of keys) {
        if (ACTIVITY_ROW_FIELDS.has(key)) continue
        // SAFETY: both are plain summary rows; `key` comes from their own keys.
        if (!Object.is((before as unknown as Record<string, unknown>)[key], (row as unknown as Record<string, unknown>)[key])) return false
      }
    }
  }
  if (projections !== previousProjections) {
    if (Object.keys(projections).length !== Object.keys(previousProjections).length) return false
    for (const [id, projection] of Object.entries(projections) as [SessionId, SessionProjectionSnapshot][]) {
      const before = previousProjections[id]
      if (before === projection) continue
      if (before === undefined || before.state !== projection.state || before.error !== projection.error) return false
    }
  }
  return true
}

/** Host catalog and local reference allocator; view selection remains outside the Controller. */
export class ClientSessions implements ISessions {
  /**
   * The wire schema's own result bound, re-exposed for presentation plugins as
   * injected data. Not per-connection state: the `session.search` response
   * schema caps `items` at this constant, so every transport (fixture included)
   * reports the same number.
   */
  readonly searchResultLimit = SESSION_SEARCH_RESULT_LIMIT
  /** Catalog metadata and local reference-source projection. */
  readonly list: SnapshotStore<SessionListState>
  /** The object-layer instance cluster and frame dispatch entry. */
  private readonly manager: SessionManager
  private readonly scopes = new Map<SessionId, ScopeRecord>()
  /** Stable per-id sources retained for the Client root lifetime, including across generation replacement. */
  private readonly retainObservers = new Map<SessionId, RetentionObserver>()
  /** Released generations kept open, oldest first. */
  private readonly parked = new Set<SessionId>()
  /** Rows whose retention changed since the list last published; one switch retains and releases several sources. */
  private readonly retentionDirty = new Set<SessionId>()
  /** Last published summary per manager list entry; entries keep their identity while unchanged. */
  private readonly summaryByEntry = new WeakMap<SessionListEntry, SessionSummary>()
  private readonly scopeDrops = new Set<Promise<void>>()
  /** When the list last published, and the pending publish of activity-only changes coalesced behind it. */
  private listPublishedAt = 0
  private deferredListPublish: ReturnType<typeof setTimeout> | undefined
  private closed = false
  private readonly lifetime = new AbortController()
  readonly drafts: ClientSessionDrafts

  /**
   * @param ctx - client root context (scope fibers mount under it).
   * @param remote - generated Remote namespaces shared with every Session.
   */
  constructor(
    private readonly rootCtx: Context,
    remote: SessionRemotes,
  ) {
    this.manager = new SessionManager(remote)
    this.list = createSnapshotStore<SessionListState>({
      ids: [], byId: {}, phase: 'pending', projectionsBySession: {},
    })
    this.drafts = new ClientSessionDrafts({
      begin: opts => this.manager.beginProvisional(opts),
      defer: (id, created, beforeRpc) => { this.manager.deferCreation(id, created, beforeRpc) },
      materialize: async metadata => {
        const result = await this.manager.create({
          sessionId: metadata.sessionId, cwd: metadata.cwd,
          ...(metadata.workspaceId === undefined ? {} : { workspaceId: metadata.workspaceId }),
          ...(metadata.agentPreset === undefined ? {} : { agentPreset: metadata.agentPreset }),
        })
        if (!result.ok) throw new SessionCreateError(result.error, metadata.sessionId)
        this.projectList()
        return result.value.sessionId
      },
      selectModel: async (sessionId, selection) => {
        const result = await remote.session.selectModel({ sessionId, ...selection })
        if (!result.ok) throw new SessionCreateError(result.error, sessionId)
      },
      selectPreset: async (sessionId, agentPreset) => {
        const result = await rootCtx.remote.agentPresets.select(sessionId, agentPreset)
        if (!result.ok) throw new SessionCreateError(result.error, sessionId)
      },
      finish: id => { this.manager.finishDeferred(id) },
      discard: id => { this.manager.discardDeferred(id) },
      lookup: id => {
        const row = this.list.getSnapshot().byId[id]
        if (row === undefined || !row.blank || row.cwd === undefined) return undefined
        const workspaceId = rootCtx.get('workspaces')?.list.getSnapshot().items
          .find(workspace => workspace.sessionIds.includes(id))?.workspaceId
        return { sessionId: id, cwd: row.cwd, preview: '', ...(workspaceId === undefined ? {} : { workspaceId }) }
      },
      failed: (id, error) => {
        this.manager.handleSessionError(id, error instanceof Error ? error.message : String(error))
      },
    })
    this.projectList()
    rootCtx.reflect.provide('sessionDrafts', this.drafts, undefined)
    const disposeManagerProjection = this.manager.subscribe(() => { this.projectList() })
    rootCtx.effect(() => async () => {
      this.closed = true
      clearTimeout(this.deferredListPublish)
      this.lifetime.abort(new Error('Session Controller is disposed'))
      this.drafts.dispose()
      disposeManagerProjection()
      const scopes = [...this.scopes]
      this.scopes.clear()
      for (const [, record] of scopes) {
        record.live = false
        record.session.unbindScope()
      }
      const managerDisposal = this.manager.dispose()
      for (const [id, record] of scopes) {
        this.startScopeDrop(id, record)
        this.publishRetention(id)
      }
      await this.drainScopeDrops()
      await managerDisposal
    }, 'session-controller.client.sessions')
    rootCtx.reflect.provide('sessions', this, undefined)
  }

  retain(target: SessionTarget, options: SessionRetainOptions): SessionReference {
    const { source, signal } = options
    signal?.throwIfAborted()
    if (this.closed) throw new Error('Session Controller is disposed')
    const id = this.manager.resolveTarget(target)
    const reference = this.retainScope(id, source)
    try {
      const session = this.manager.get(id)
      const opening = session.open()
      if (this.drafts.list.getSnapshot()[id]?.local === true && ['mainView', 'sidebarView'].includes(source)) {
        // A local view needs the binding, not a Host history document which does not exist yet.
        reference.attachBinding(signal)
        void opening.catch((error: unknown) => {
          // Leaving an empty local view deliberately rejects its creation gate.
          if (this.closed || this.scopes.get(id)?.session !== session) return
          this.manager.handleSessionError(id, error instanceof Error ? error.message : String(error))
        })
      } else {
        reference.attachOpening(opening, signal)
      }
      return reference
    } catch (error) {
      reference.release()
      throw error
    }
  }

  async using<T>(
    target: SessionTarget,
    options: SessionRetainOptions,
    operation: (reference: SessionReference) => T | Promise<T>,
  ): Promise<T> {
    const id = typeof target === 'string' ? target : target.childSessionId
    if (this.drafts.list.getSnapshot()[id]?.local === true) {
      const signal = options.signal === undefined
        ? this.lifetime.signal
        : AbortSignal.any([this.lifetime.signal, options.signal])
      // Catalog warmup and other operations must not pin an otherwise abandoned blank view.
      await this.drafts.whenCreated(id, signal)
    }
    const reference = this.retain(target, options)
    try {
      await reference.ready
      return await operation(reference)
    } finally {
      reference.release()
    }
  }

  retainInfo(id: SessionId): ObservableSnapshot<SessionRetainInfo> {
    let observer = this.retainObservers.get(id)
    if (observer === undefined) {
      const listeners = new Set<() => void>()
      observer = {
        listeners,
        published: this.retentionSnapshot(id),
        source: {
          getSnapshot: () => this.retentionSnapshot(id),
          subscribe: (listener) => {
            listeners.add(listener)
            return () => { listeners.delete(listener) }
          },
        },
      }
      this.retainObservers.set(id, observer)
    }
    return observer.source
  }

  /**
   * Resolve an already discovered direct-parent address without opening it.
   * Feature plugins use this to avoid Agent-bound RPCs in persisted child views.
   * @param id - possible addressed child id.
   * @returns A retained, catalog-derived, or unknown-mode listed address, without retaining a new selection or scope.
   */
  subagentAddress(id: SessionId): SubagentAddress | undefined {
    return this.manager.subagentAddress(id)
  }

  /**
   * Read projections without starting migration; retry failed or migration-deferred reads.
   * @param sessionId - Session to inspect without opening its conversation.
   */
  refreshProjections(sessionId: SessionId): Promise<void> {
    return this.manager.refreshProjections(sessionId)
  }

  /**
   * Refresh the real Session baseline, reusing an in-flight pull.
   * @returns completion of the current or newly started baseline pull.
   */
  refresh(): Promise<void> {
    return this.manager.refreshList()
  }

  /**
   * Search the Host's visible message-content index. Results stay
   * request-local; the list snapshot remains the metadata authority.
   * @param query - non-blank literal phrase.
   * @param signal - cancellation for a superseded search.
   * @returns bounded results or a business/transport error.
   */
  search(
    query: string,
    signal: AbortSignal,
  ): Promise<RemoteResult<{ items: SessionSearchResultItem[]; hasMore: boolean }>> {
    return this.manager.search(query, signal)
  }

  /**
   * Apply one Session Controller live-control frame.
   * @param frame - baseline or live control replacement.
   */
  handleControlFrame(frame: Parameters<SessionManager['handleControlFrame']>[0]): void {
    this.manager.handleControlFrame(frame)
  }

  /**
   * Apply one remotely forwarded Session-list addition.
   * @param summary - current Host summary for the added Session.
   */
  handleSessionAdded(summary: Parameters<SessionManager['handleSessionAdded']>[0]): void {
    this.manager.handleSessionAdded(summary)
  }

  /**
   * Apply one remotely forwarded Session removal.
   * @param sessionId - removed Session identity.
   */
  handleSessionRemoved(sessionId: Parameters<SessionManager['handleSessionRemoved']>[0]): void {
    this.manager.handleSessionRemoved(sessionId)
  }

  /**
   * Apply one remotely forwarded running-state change.
   * @param args - Session identity and current Agent running state.
   */
  handleSessionStatus(...args: Parameters<SessionManager['handleSessionStatus']>): void {
    this.manager.handleSessionStatus(...args)
  }

  /**
   * Apply one remotely forwarded list-activity change.
   * @param args - Session identity and durable activity timestamp.
   */
  handleSessionActivity(...args: Parameters<SessionManager['handleSessionActivity']>): void {
    this.manager.handleSessionActivity(...args)
  }

  /**
   * Apply one remotely forwarded Agent failure.
   * @param args - Session identity and caller-visible failure description.
   */
  handleSessionError(...args: Parameters<SessionManager['handleSessionError']>): void {
    this.manager.handleSessionError(...args)
  }

  /** Rebuild the Session baseline and every opened window after connection. */
  handleConnected(): void {
    this.manager.handleConnected()
  }

  /** Re-pull a failed list at once: the page learned that the Host answers again. */
  handleHostReachable(): void {
    void this.manager.retryFailedList()
  }

  /**
   * Create a Host Session and publish its catalog row before resolving.
   * Callers retain the returned identity before borrowing its binding.
   * @param opts - target workspace or directory, an optional blank Session to reuse, and an optional Agent preset.
   * @returns the created or reused session id.
   * @throws {SessionCreateError} with the requested id.
   */
  async create(opts: {
    workspaceId?: WorkspaceId
    cwd?: string
    sessionId?: SessionId
    agentPreset?: string
  } = {}): Promise<SessionId> {
    const result = await this.manager.create(opts)
    if (!result.ok) throw new SessionCreateError(result.error, opts.sessionId)
    this.projectList()
    return result.value.sessionId
  }

  /**
   * Create a Host Session without waiting for it: the provisional blank row is
   * published synchronously, so a caller may navigate to, retain and type into
   * the identity before `session/create` answers.
   * @param opts - target workspace or directory, an optional blank Session to reuse, and an optional Agent preset.
   * @returns the addressable identity and the promise settling on the Host's identity.
   */
  createOptimistic(opts: {
    workspaceId?: WorkspaceId
    cwd?: string
    sessionId?: SessionId
    agentPreset?: string
  } = {}): SessionCreateHandle {
    const sessionId = this.manager.beginProvisional({
      ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
      ...(opts.sessionId === undefined ? {} : { sessionId: opts.sessionId }),
    })
    const settled = this.manager.settleProvisional(sessionId, {
      ...(opts.workspaceId === undefined ? {} : { workspaceId: opts.workspaceId }),
      ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
      ...(opts.agentPreset === undefined ? {} : { agentPreset: opts.agentPreset }),
    }).then((result) => {
      if (!result.ok) throw new SessionCreateError(result.error, sessionId)
      return result.value.sessionId
    })
    this.projectList()
    return { sessionId, settled }
  }

  /**
   * Fork a session from an exact inclusive prefix of the source (same
   * synchronous-addressability guarantee as {@link ClientSessions.create}:
   * on resolution the child is catalogued and may be explicitly retained).
   * @param opts - source session id, the optional exact inclusive boundary
   *   seq (a real event seq the caller already knows; a cut inside an open
   *   turn is balanced Host-side with synthetic closers, and omission selects
   *   the latest completed-turn prefix), and whether to increment an
   *   inherited durable title, skipping numbers Host-listed titles already use,
   *   before resolving, plus permission to start source migration.
   * @returns the child session id.
   * @throws {SessionForkError} with the source id.
   * @throws {Error} when a requested child-title rename fails after creation.
   */
  async fork(opts: {
    sessionId: SessionId
    atSeq?: number
    increaseTitle?: boolean
    onCreated?: (childId: SessionId) => void
    allowMigration?: boolean
  }): Promise<SessionId> {
    const sourceTitle = opts.increaseTitle
      ? this.list.getSnapshot().byId[opts.sessionId]?.title
      : undefined
    const result = await this.manager.fork({
      sessionId: opts.sessionId,
      ...(opts.atSeq === undefined ? {} : { atSeq: SessionSeq(opts.atSeq) }),
      ...(opts.allowMigration === undefined ? {} : { allowMigration: opts.allowMigration }),
    })
    if (!result.ok) throw new SessionForkError(result.error, opts.sessionId)
    this.projectList()
    const childId = result.value.sessionId
    opts.onCreated?.(childId)
    if (sourceTitle !== undefined) {
      const list = this.list.getSnapshot()
      const taken = new Set(list.ids.flatMap(id => list.byId[id]?.title ?? []))
      const renamed = await this.manager.rename(childId, increasedForkTitle(sourceTitle, taken))
      if (!renamed.ok) throw new Error(`fork child rename failed: ${renamed.error.code}: ${renamed.error.message}`)
    }
    return childId
  }

  /**
   * Borrow an already-retained Agent-scoped Context.
   * @param id - session id (the agent identity — 1:1 same axis).
   * @returns the scoped Context, or undefined without a retained generation.
   */
  scope(id: SessionId): AgentContext | undefined {
    return this.scopes.get(id)?.ctx
  }

  /**
   * Retain a validated Gateway identity synchronously, without history or catalog I/O.
   * @param id - Host-projected Session identity, possibly not yet catalogued.
   * @returns a Gateway-source reference owned by the invocation.
   */
  retainAgentScope(id: SessionId): SessionReference {
    if (this.closed) throw new Error('Session Controller is disposed')
    return this.retainScope(id, 'gateway')
  }

  /**
   * Read the Agent scope tag off a context. Service-method boundary: fetch
   * bundles must reach scope resolution through ctx.sessions — a cross-bundle
   * value import of the standalone helper would inline a second module
   * instance whose private tag Symbol never matches.
   * @param ctx - any client context.
   * @returns the session id, or undefined on root contexts.
   */
  scopeOf(ctx: Context): SessionId | undefined {
    return scopeTagOf(ctx)
  }

  /**
   * Resolve the business Session behind an Agent-scoped context — the one
   * hop every scoped consumer (event listeners, per-session controllers)
   * takes from ctx-space into object-space (the client mirror of host
   * `agent.session`). Same service-method boundary as
   * {@link ClientSessions.scopeOf}.
   * @param ctx - an Agent-scoped context.
   * @returns the matching live Session, or undefined for an untagged or ended generation.
   */
  sessionOf(ctx: Context): SessionFace | undefined {
    const id = scopeTagOf(ctx)
    if (id === undefined) return undefined
    const record = this.scopes.get(id)
    return record !== undefined && scopeIdentityOf(record.ctx) === scopeIdentityOf(ctx)
      ? record.binding.session
      : undefined
  }

  /**
   * Borrow an already-retained binding without extending its lifetime.
   * @param id - Session identity.
   * @returns the live binding, or undefined without a retained generation.
   */
  binding(id: SessionId): SessionBinding | undefined {
    return this.scopes.get(id)?.binding
  }

  private retainScope(id: SessionId, source: SessionReferenceSource): ClientSessionReference {
    this.parked.delete(id)
    const record = this.scopes.get(id) ?? this.materializeScope(id)
    const previous = record.retention
    record.retention = Object.freeze({
      referenceCount: previous.referenceCount + 1,
      retainedBy: freezeRetainedBy({ ...previous.retainedBy, [source]: (previous.retainedBy[source] ?? 0) + 1 }),
    })
    const reference = new ClientSessionReference(id, record, () => {
      if (!record.live) return
      const count = record.retention.referenceCount - 1
      const { [source]: sourceCount = 0, ...otherSources } = record.retention.retainedBy
      const retainedBy = sourceCount > 1 ? { ...otherSources, [source]: sourceCount - 1 } : otherSources
      record.retention = count === 0
        ? EMPTY_RETAIN_INFO
        : Object.freeze({ referenceCount: count, retainedBy: freezeRetainedBy(retainedBy) })
      if (count === 0) this.parkScope(id, record)
      else this.publishRetention(id)
    })
    if (this.list.getSnapshot().byId[id] === undefined && this.manager.subagentAddress(id) !== undefined) {
      this.projectList()
    }
    this.publishRetention(id)
    return reference
  }

  /**
   * Keep the last released generations open instead of retiring them: switching back to a recent thread then reuses
   * its open history and live stream instead of reopening and repaging it. A local draft that would be abandoned,
   * and every generation past the limit, retires as before.
   */
  private parkScope(id: SessionId, record: ScopeRecord): void {
    if (this.closed || this.drafts.list.getSnapshot()[id]?.local === true) {
      this.retireScope(id, record)
      return
    }
    this.parked.delete(id)
    this.parked.add(id)
    this.publishRetention(id)
    for (const parkedId of this.parked) {
      if (this.parked.size <= PARKED_SCOPE_LIMIT) break
      this.parked.delete(parkedId)
      const parkedRecord = this.scopes.get(parkedId)
      if (parkedRecord !== undefined && parkedRecord.retention.referenceCount === 0) this.retireScope(parkedId, parkedRecord)
    }
  }

  private retentionSnapshot(id: SessionId): SessionRetainInfo {
    return this.scopes.get(id)?.retention ?? EMPTY_RETAIN_INFO
  }

  private publishRetention(id: SessionId): void {
    // A thread switch retains and releases four sources (main view and sidebar view, old and new thread); each list
    // publication re-runs every list subscriber. The rows publish once, in the next task: the thread on screen comes
    // from uiSession's current binding, so the switch paints before the retain counts reach list readers.
    if (this.retentionDirty.size === 0) setTimeout(this.publishRetainedRows, 0)
    this.retentionDirty.add(id)
    const observer = this.retainObservers.get(id)
    const snapshot = this.retentionSnapshot(id)
    if (observer === undefined || observer.published === snapshot) return
    observer.published = snapshot
    notifySubscribers(observer.listeners, '[session-controller] reference sources')
  }

  private readonly publishRetainedRows = (): void => {
    const state = this.list.getSnapshot()
    let byId: SessionListState['byId'] | undefined
    for (const id of this.retentionDirty) {
      const row = (byId ?? state.byId)[id]
      const retainedBy = this.retentionSnapshot(id).retainedBy
      if (row === undefined || row.retainedBy === retainedBy) continue
      byId ??= { ...state.byId }
      byId[id] = { ...row, retainedBy }
    }
    this.retentionDirty.clear()
    if (byId !== undefined) this.list.set({ ...state, byId })
  }

  private retireScope(id: SessionId, record: ScopeRecord, disposeFiber = true): void {
    if (!record.live) return
    this.parked.delete(id)
    record.live = false
    if (this.scopes.get(id) === record) this.scopes.delete(id)
    record.session.unbindScope()
    const sessionDisposal = this.manager.drop(id, record.session)
    this.drafts.abandonEmpty(id)
    this.projectList()
    this.publishRetention(id)
    this.startScopeDrop(id, record, disposeFiber, sessionDisposal)
  }

  /** Materialize one scope after its caller establishes that the id may be addressed. */
  private materializeScope(id: SessionId): ScopeRecord {
    const { fiber, ctx } = createScope(this.rootCtx, id)
    const session = this.manager.get(id)
    // The Session owns its scoped dispatch point (host Agent.loopCtx mirror);
    // mint and bind are one step so a live scope record implies a bound actx.
    session.bindScope(ctx)
    const binding: SessionBinding = { sessionId: id, session, eventSource: session.eventSource, ctx }
    const record: ScopeRecord = {
      fiber,
      ctx,
      binding,
      session,
      retention: EMPTY_RETAIN_INFO,
      live: true,
    }
    this.scopes.set(id, record)
    ctx.effect(() => () => { this.retireScope(id, record, false) }, 'session-controller: exact generation')
    return record
  }

  /** Project the manager's list snapshot into the store (title derivation is display-only). */
  private projectList(): void {
    const previousById = this.list.getSnapshot().byId
    const {
      items, phase, projectionsBySession,
    } = this.manager.getListSnapshot()
    const ids: SessionId[] = []
    const byId: Record<SessionId, SessionSummary> = {}
    for (const entry of items) {
      ids.push(entry.sessionId)
      const retainedBy = this.retentionSnapshot(entry.sessionId).retainedBy
      // The manager keeps an unchanged row's entry identity, so its summary is reused instead of rebuilt:
      // a running turn republishes the whole list several times, and rebuilding ~3k rows each time costs a frame.
      const cached = this.summaryByEntry.get(entry)
      if (cached !== undefined && cached.retainedBy === retainedBy) {
        byId[entry.sessionId] = cached
        continue
      }
      byId[entry.sessionId] = {
        id: entry.sessionId,
        displayTitle: displayTitleOf(entry.title, entry.cwd, entry.sessionId),
        running: entry.running,
        retainedBy,
        blank: entry.blank,
        updatedAt: entry.updatedAt,
        ...(entry.createdAt === undefined ? {} : { createdAt: entry.createdAt }),
        formatStatus: entry.formatStatus,
        ...(entry.mirroredRuntimeId === undefined ? {} : { mirroredRuntimeId: entry.mirroredRuntimeId }),
        ...(entry.projectionValues === undefined
          ? {}
          : { projectionValues: entry.projectionValues }),
        ...(entry.title !== undefined ? { title: entry.title } : {}),
        ...(entry.cwd !== undefined ? { cwd: entry.cwd } : {}),
        ...(entry.parentSessionId !== undefined ? { parentId: entry.parentSessionId } : {}),
        ...(entry.origin !== undefined ? { origin: entry.origin } : {}),
      }
    }
    for (const [parentId, projection] of Object.entries(projectionsBySession)) {
      for (const child of projection.values.subagentCatalog ?? []) {
        if (child.mode === 'external') continue
        const childId = child.id
        const summary = byId[childId]
        const projectionValues = summary?.projectionValues ?? this.manager.projectionValues(childId)
        const projectedTitle = projectionValues?.title
        const title = typeof projectedTitle === 'string' && projectedTitle !== '' ? projectedTitle : undefined
        const displayTitle = title ?? child.label ?? childId
        if (summary === undefined) {
          const running = this.scopes.get(childId)?.session.getSnapshot().running ?? false
          const retainedBy = this.retentionSnapshot(childId).retainedBy
          const before = previousById[childId]
          // A streaming parent republishes its catalog about once a second: reuse the unchanged child row instead of
          // minting one per child per publish.
          if (before !== undefined && before.displayTitle === displayTitle && before.parentId === parentId
            && before.origin === 'subagent' && before.running === running && before.blank === false && before.updatedAt === 0
            && before.retainedBy === retainedBy && before.projectionValues === projectionValues && before.title === title
            && Object.keys(before).length === 8 + (projectionValues === undefined ? 0 : 1) + (title === undefined ? 0 : 1)) {
            byId[childId] = before
            continue
          }
          byId[childId] = {
            id: childId, displayTitle, parentId: parentId as SessionId,
            origin: 'subagent', running, blank: false, updatedAt: 0, retainedBy,
            ...(projectionValues === undefined ? {} : { projectionValues }),
            ...(title === undefined ? {} : { title }),
          }
        } else if (summary.displayTitle !== displayTitle || summary.projectionValues !== projectionValues) {
          byId[childId] = {
            ...summary,
            displayTitle,
            ...(projectionValues === undefined ? {} : { projectionValues }),
          }
        }
      }
    }
    for (const [id, record] of this.scopes) {
      if (byId[id] !== undefined) continue
      const address = this.manager.subagentAddress(id)
      if (address === undefined) continue
      const previous = previousById[id]
      const snapshot = record.session.getSnapshot()
      const projectionValues = this.manager.projectionValues(id)
      const projectedTitle = projectionValues?.title
      const title = typeof projectedTitle === 'string' && projectedTitle !== '' ? projectedTitle : previous?.title
      byId[id] = {
        ...(previous ?? { id, displayTitle: id, updatedAt: 0 }),
        running: snapshot.running,
        retainedBy: record.retention.retainedBy,
        blank: snapshot.blank,
        parentId: address.parentSessionId,
        origin: 'subagent',
        ...(projectionValues === undefined ? {} : { projectionValues }),
        ...(title === undefined ? {} : { title, displayTitle: title }),
      }
    }
    // The manager rebuilds every row and projection snapshot per flush; publishing those copies made
    // each streamed event re-render every list consumer. Share what did not change, and skip the set.
    const previous = this.list.getSnapshot()
    const next = shareListSnapshot(previous, { ids, byId, phase, projectionsBySession })
    for (const entry of items) {
      const summary = next.byId[entry.sessionId]
      if (summary !== undefined) this.summaryByEntry.set(entry, summary)
    }
    if (next !== previous) {
      const wait = this.listPublishedAt + LIST_ACTIVITY_PUBLISH_INTERVAL_MS - Date.now()
      if (wait > 0 && next.ids === previous.ids && previous.phase === phase
        && onlyActivityChanged(previous.byId, next.byId, previous.projectionsBySession, next.projectionsBySession)) {
        this.deferredListPublish ??= setTimeout(() => {
          this.deferredListPublish = undefined
          if (!this.closed) this.projectList()
        }, wait)
      } else {
        clearTimeout(this.deferredListPublish)
        this.deferredListPublish = undefined
        this.listPublishedAt = Date.now()
        this.list.set(next)
      }
    }
    const { nonblank, hostIds } = this.manager.draftEvidence()
    this.drafts.reconcile(nonblank, hostIds)
  }

  private startScopeDrop(
    id: SessionId,
    record: ScopeRecord,
    disposeFiber = true,
    sessionDisposal = this.manager.drop(id, record.session),
  ): void {
    const drop = this.dropScope(record, disposeFiber, sessionDisposal)
    this.scopeDrops.add(drop)
    void drop.then(
      () => { this.scopeDrops.delete(drop) },
      () => { this.scopeDrops.delete(drop) },
    )
  }

  private async drainScopeDrops(): Promise<void> {
    while (this.scopeDrops.size > 0) {
      await Promise.allSettled([...this.scopeDrops])
    }
  }

  /** Await the already-withdrawn Session and scoped cleanup to quiescence. */
  private async dropScope(
    record: ScopeRecord,
    disposeFiber: boolean,
    sessionDisposal: Promise<void>,
  ): Promise<void> {
    await Promise.allSettled([sessionDisposal, ...disposeFiber ? [record.fiber.dispose()] : []])
  }
}
