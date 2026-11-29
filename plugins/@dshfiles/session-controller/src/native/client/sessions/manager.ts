/** Host catalog, durable projection caches, and explicitly retained Client instances. */

import type { SubagentAddress } from '@deepseek-ai/dsh-subagent/client'
import { SessionSeq, type SessionId, type SessionSeqCursor } from '@deepseek-ai/dsh-session/types'
import type { SessionProjectionMap, SessionProjectionViewValues } from '@deepseek-ai/dsh-session-projection/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type {
  SessionControlBaseline,
  SessionControlValueFrame,
  SessionProjectionHints,
  SessionRenameValue,
  SessionSummary,
} from '../../types.ts'
import { mergeOrderedBaseline } from '../ordered-baseline.ts'
import { isRemoteFailure } from '@deepseek-ai/dsh-api-gateway/client'
import { brandString } from '@deepseek-ai/dsh-brand'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { RemoteFailure, RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { SessionListEntry, TitledSessionSummary } from './lineage.ts'
import { flattenLineage } from './lineage.ts'
// Type-only merge edge: the title domain's client-namespace outlet declares
// the 'title' projection key this manager projects into list rows (and any
// useProjection('title') consumer reads). Zero value imports by construction.
import type {} from '@deepseek-ai/dsh-session-title/client'
import { Notifier } from './notifier.ts'
import { ProjectionValueStore } from './projection-store.ts'
import { Session } from './session.ts'
import type { SessionRemotes } from './remotes.ts'
import type { SessionTarget } from '../contract/sessions.ts'

function sessionSeqCursor(value: number): SessionSeqCursor {
  return value === -1 ? -1 : SessionSeq(value)
}

/**
 * Projection columns the list surface itself consumes: `title` and
 * `sessionListMetadata` build each row, while the sidebar's lineage and the jj
 * panel read prompted-turn counts, questions and subagent facts from
 * `projectionValues`. Everything else (turn outlines, token totals, cost
 * estimates, image limits, model selection, todos, goal, inbox) is read from the
 * opened Session's baseline: `turnOutline` alone was 45 % of the listed bytes,
 * for a count, and `tokenUsage` 21 % for the stock ui-subagent lineage, which
 * thread-sidebar's lineage shadows (it shows no token totals).
 */
const LIST_PROJECTIONS = [
  'title',
  'sessionListMetadata',
  'promptedTurnCount',
  'userQuestions',
  'subagentTiming',
  'threadSidebarModelRoute',
  'subagent',
] as const

/**
 * Full projection state stays resident for the last few viewed Sessions. A Session's
 * history baseline carries every registered key (turn outlines, goals, todos, usage);
 * keeping that for every thread ever opened grows the tab with the browsing session.
 * The rest keeps only what its list row reads (see LIST_ROW_STATE_KEYS).
 */
const RESIDENT_SESSION_STATE_LIMIT = 3

/** Values a list row still reads after its Session's history state is released. */
const LIST_ROW_STATE_KEYS = ['title', 'sessionListMetadata', 'promptedTurnCount'] as const

/** Delays before re-pulling a failed list: 1 s, 2 s, 5 s, then every 10 s while the connection holds. */
const LIST_RETRY_DELAYS_MS = [1_000, 2_000, 5_000, 10_000] as const

/**
 * Session instances nobody renders that stay instantiated. The sidebar restores and revisits threads freely, and a
 * resident instance carries its whole event window; past this many, the least recently viewed unsubscribed instance
 * is released and rebuilt (with a fresh window) the next time a view opens it.
 */
const RESIDENT_UNMOUNTED_SESSION_LIMIT = 4

/**
 * The generated Remote client type still describes the native list request.
 * The fork's Host accepts the selector, so this boundary adapter widens only
 * that one call.
 */
const listSessions = (
  remote: SessionRemotes['session'],
  projections?: readonly string[],
): ReturnType<SessionRemotes['session']['list']> =>
  // SAFETY: the Host descriptor accepts the optional selector after this fork's typert patch.
  (remote.list as unknown as (request: { readonly projections?: readonly string[] }) => ReturnType<SessionRemotes['session']['list']>)(
    projections === undefined ? {} : { projections },
  )

/**
 * List arrival lifecycle, orthogonal to the pull-activity `state` axis:
 * `pending` (no successful pull yet — an empty items array means "nothing
 * arrived", not "nothing exists") → `ready` (at least one pull landed).
 * Monotone: `ready` never steps back — later pull failures and reconnect
 * re-pulls ride the `state`/`error` axis, which is where failure is modeled
 * (no `error` phase here; that would duplicate `state`).
 */
export type SessionListPhase = 'pending' | 'ready'

/** Request-local content hit returned to sidebar search consumers. */
export interface SessionSearchResultItem {
  sessionId: SessionId
  snippet: string
}

/** Immutable session-list snapshot for useSessionList. */
export interface SessionListSnapshot {
  items: readonly SessionListEntry[]
  state: 'idle' | 'loading' | 'error'
  /** Arrival lifecycle (see {@link SessionListPhase}); `state` stays the pull-activity axis. */
  phase: SessionListPhase
  error: RemoteFailure | null
  projectionsBySession: Readonly<Record<SessionId, SessionProjectionSnapshot>>

}

/**
 * Every projection value the store currently holds, with the summary mark
 * stripped, and the lifecycle of its explicit baseline read. This is the full
 * attached-Session set, not a list row's summary contract (see
 * `SessionListEntry.projectionValues`).
 */
export interface SessionProjectionSnapshot {
  readonly values: Readonly<Partial<SessionProjectionViewValues>>
  readonly state: 'idle' | 'loading' | 'ready' | 'migration-required' | 'error'
  readonly error: RemoteFailure | null
}

interface ProjectionInflight {
  readonly promise: Promise<void>
  readonly controller: AbortController
}

type ProjectionLoad = Omit<SessionProjectionSnapshot, 'values'>

type SessionListMutation =
  | { kind: 'upsert' | 'placeholder'; summary: SessionSummary }
  | { kind: 'remove'; sessionId: SessionId }
  | { kind: 'status'; sessionId: SessionId; running: boolean; agentAvailable: boolean }
  | { kind: 'activity'; sessionId: SessionId; updatedAt: number }
  /** Local first-send flip: the sender clears blank without waiting for a host frame. */
  | { kind: 'engaged'; sessionId: SessionId }

/** One in-flight full list pull; its identity is the fence a reconnect invalidates. */
interface ListFlight {
  readonly promise: Promise<void>
  readonly mutations: SessionListMutation[]
}

/** List arrival lifecycle as one value: pull activity, monotone arrival phase and the single flight. */
interface ListLifecycle {
  readonly state: 'idle' | 'loading' | 'error'
  readonly phase: SessionListPhase
  readonly error: RemoteFailure | null
  readonly flight: ListFlight | null
}

/**
 * One provisional identity's lifecycle: its list row, the Host creation it waits on, and the
 * local draft gate. The row is null when a creation settles without a published placeholder.
 */
type ProvisionalRecord =
  | { readonly kind: 'row'; readonly summary: SessionSummary }
  | { readonly kind: 'creating'; readonly summary: SessionSummary | null; readonly creation: Promise<SessionId> }
  | {
    readonly kind: 'deferred'
    readonly summary: SessionSummary | null
    readonly creation: Promise<SessionId>
    readonly beforeRpc: (signal?: AbortSignal) => Promise<void>
  }

/** Instance cluster + frame entry + the session list. */
export class SessionManager {
  private readonly sessions = new Map<SessionId, Session>()
  /** In-flight Session disposals remain here after instances leave `sessions`, so manager disposal can await quiescence. */
  private readonly sessionDisposals = new Set<Promise<void>>()
  /**
   * Accepted/running presentation must survive a later empty-history list
   * response. Host-asserted running is recorded even before a row, instance, or
   * address holds the identity — the listing that would hold it may not have
   * landed yet — while the client-local acceptance callback requires a current
   * holder, because it can arrive from a replaced or already-dropped Session.
   */
  private readonly engagedSessions = new Set<SessionId>()
  private disposed = false
  /** Per-session projection value stores, retained independently of instance arrival (the
   *  title-snapshot precedent, generalized): push frames land here whether or not the Session
   *  is instantiated (list rows read the 'title' key), and an instantiated Session adopts the
   *  same store so history-baseline seeding and frames converge on one row set. */
  private readonly projectionStores = new Map<SessionId, ProjectionValueStore>()
  private summaries: SessionSummary[] = []
  private list: ListLifecycle = { state: 'idle', phase: 'pending', error: null, flight: null }
  private readonly addresses = new Map<SessionId, SubagentAddress>()
  private readonly projectionLoads = new Map<SessionId, ProjectionLoad>()
  private readonly projectionInflight = new Map<SessionId, ProjectionInflight>()
  /**
   * Rows whose Host creation is still in flight: they must survive a list pull
   * (the Host cannot list a Session it has not created yet) and disappear when
   * the creation is refused.
   */
  private readonly provisional = new Map<SessionId, ProvisionalRecord>()
  private readonly hostNonblank = new Set<SessionId>()
  private readonly hostKnown = new Set<SessionId>()
  /** Viewed Session ids, oldest first: bounds how much history projection state stays resident. */
  private readonly viewedSessions: SessionId[] = []
  /** Guards the release pass: `drop` re-enters state release, and the pass already mutates `sessions`. */
  private releasingSessions = false
  /** Consecutive failed list pulls; picks the next retry delay. */
  private listFailures = 0
  private listRetry: ReturnType<typeof setTimeout> | undefined


  private listSnapshotCache: SessionListSnapshot
  /** Entry-identity cache (reference stability): list rebuilds reuse the previous entry
   *  object when every field matches — wire refreshes mint all-new summary objects, so identity
   *  must be recovered by value or every SessionListItem memo misses on every refresh. */
  private entryCache = new Map<SessionId, SessionListEntry>()
  private itemsCache: readonly SessionListEntry[] = []
  /** Summaries `itemsCache` was flattened from: while unchanged, row order and lineage depth are unchanged too. */
  private itemsSource: readonly SessionSummary[] | undefined
  /** Per-row inputs besides the summary that each cached entry was built from. */
  private readonly entryInputs = new WeakMap<SessionListEntry, { readonly values: unknown; readonly blank: boolean }>()
  private readonly notifier = new Notifier(() => {
    this.listSnapshotCache = this.buildListSnapshot()
  })

  /** @param remote - generated Remote namespaces used by catalog and history readers. */
  constructor(private readonly remote: SessionRemotes) {
    this.listSnapshotCache = this.buildListSnapshot()
  }

  /**
   * Resolve an acquisition target without materializing a Session.
   * @param target - known identity or durable direct-parent address.
   * @returns the resolved identity with its explicit or catalog-derived history route installed.
   */
  resolveTarget(target: SessionTarget): SessionId {
    const id = typeof target === 'string' ? target : target.childSessionId
    const address = typeof target === 'string' ? this.subagentAddress(id) : target
    if (typeof target === 'string'
      && !this.sessions.has(id)
      && !this.summaries.some(summary => summary.sessionId === id)
      && address === undefined) {
      throw new Error(`sessions.retain: unknown session ${id}`)
    }
    if (address !== undefined) this.addresses.set(id, address)
    this.sessions.get(id)?.configureSubagent(address)
    return id
  }

  /**
   * Resolve an address for breadcrumb navigation without retaining transport authority.
   * @param sessionId - possible child id in received Session metadata.
   * @returns A retained address, then a catalog address, then an unknown-mode address
   *   from a listed subagent header; undefined without that evidence.
   */
  subagentAddress(sessionId: SessionId): SubagentAddress | undefined {
    const retained = this.addresses.get(sessionId)
    if (retained !== undefined) return retained
    for (const parentSessionId of this.projectionStores.keys()) {
      const child = this.projectionStores.get(parentSessionId)?.values().subagentCatalog
        ?.find(entry => entry.id === sessionId)
      if (child !== undefined && child.mode !== 'external') {
        return {
          parentSessionId,
          childSessionId: sessionId,
          mode: child.mode,
        }
      }
    }
    const summary = this.summaries.find(summary => summary.sessionId === sessionId)
    if (summary?.origin !== 'subagent' || summary.parentSessionId === undefined) return undefined
    return {
      parentSessionId: summary.parentSessionId,
      childSessionId: sessionId,
      mode: 'unknown',
    }
  }

  // ---- Instance management ----

  /**
   * Withdraw an exact Client instance before running its teardown callbacks.
   * @param sessionId - identity to withdraw.
   * @param expected - instance being released; a replacement is left untouched.
   * @returns completion of the detached instance's stream teardown.
   */
  drop(sessionId: SessionId, expected: Session): Promise<void> {
    const session = this.sessions.get(sessionId)
    if (session !== expected) return Promise.resolve()
    this.sessions.delete(sessionId)
    this.addresses.delete(sessionId)
    this.pruneEngagement(sessionId, this.retainedIds(this.summaries))
    this.releaseStaleSessionState()
    return this.startSessionDisposal(session)
  }

  /**
   * Stop catalog requests and dispose every resident Session.
   * @returns once catalog requests and every Session stream have stopped.
   */
  async dispose(): Promise<void> {
    this.disposed = true
    this.cancelListRetry()
    this.list = { ...this.list, state: 'idle', flight: null }
    this.notifier.markDirty()
    this.engagedSessions.clear()
    const reads = [...this.projectionInflight.values()]
    for (const { controller } of reads) controller.abort()
    this.projectionInflight.clear()
    await Promise.all(reads.map(read => read.promise))
    const sessions = [...this.sessions.values()]
    this.sessions.clear()
    this.addresses.clear()
    for (const session of sessions) void this.startSessionDisposal(session)
    await this.drainSessionDisposals()
  }

  private startSessionDisposal(session: Session): Promise<void> {
    const disposal = session.dispose()
    this.sessionDisposals.add(disposal)
    void disposal.then(
      () => { this.sessionDisposals.delete(disposal) },
      () => { this.sessionDisposals.delete(disposal) },
    )
    return disposal
  }

  private async drainSessionDisposals(): Promise<void> {
    while (this.sessionDisposals.size > 0) {
      await Promise.allSettled([...this.sessionDisposals])
    }
  }

  /**
   * Lazy build: return the existing instance or construct one (no auto-open —
   * the reference allocator opens history after binding the scope).
   * New instances reconcile retained metadata before returning.
   * @param sessionId - the session to get.
   * @returns the resident instance.
   */
  get(sessionId: SessionId): Session {
    let session = this.sessions.get(sessionId)
    if (session === undefined) {
      session = this.createSession(sessionId)
      this.sessions.set(sessionId, session)
      this.markViewed(sessionId)
      // Sync the running and blank bits from the list snapshot into the new
      // instance (consistency when the list precedes open).
      const summary = this.summaries.find(s => s.sessionId === sessionId)
      if (summary !== undefined) {
        session.handleBlank(this.effectiveBlank(summary))
        session.handleRunning(summary.running)
      } else {
        const address = this.addresses.get(sessionId)
        const child = address === undefined ? undefined : this.projectionStores.get(address.parentSessionId)?.values().subagentCatalog
          ?.find(entry => entry.id === sessionId)
        if (child !== undefined && child.mode !== 'external') {
          // A catalogued child exists only after its delegated session has
          // durable history, even though child rows do not carry `blank`.
          session.handleBlank(false)
          session.handleRunning(false)
        } else {
          // Retained metadata may have notified before this Session existed.
          session.handleBlank(true)
        }
      }
    }
    return session
  }

  private createSession(sessionId: SessionId): Session {
    const address = this.addresses.get(sessionId)
    const provisional = this.provisional.get(sessionId)
    const creation = provisional === undefined || provisional.kind === 'row' ? undefined : provisional.creation
    const beforeRpc = provisional?.kind === 'deferred' ? provisional.beforeRpc : undefined
    return new Session(sessionId, this.remote, {
      ...(address === undefined ? {} : { address }),
      // The sender's local first-send flip mirrors into the list row so the
      // session surfaces (lists filter on blank) before any host frame lands.
      onEngaged: (engaged) => {
        if (this.disposed || !this.retainedIds(this.summaries).has(engaged.sessionId)) return
        // An identity already on the ledger needs no second row mutation.
        if (!this.engagedSessions.has(engaged.sessionId)) {
          this.engagedSessions.add(engaged.sessionId)
          this.recordMutation({ kind: 'engaged', sessionId: engaged.sessionId })
        }
        this.sessions.get(engaged.sessionId)?.handleBlank(false)
      },
      ...(creation === undefined
        ? {}
        : { creation }),
      ...(beforeRpc === undefined ? {} : { beforeRpc }),
      projections: this.projectionStore(sessionId),
    })
  }

  private effectiveBlank(summary: SessionSummary): boolean {
    return summary.blank && !this.engagedSessions.has(summary.sessionId)
  }

  /**
   * Identities an engagement may still belong to: the given list rows, resident
   * Session instances, and retained child addresses.
   * @param summaries - list rows of the caller's snapshot.
   * @returns the retained identity set.
   */
  private retainedIds(summaries: readonly SessionSummary[]): Set<SessionId> {
    const retained = new Set(summaries.map(summary => summary.sessionId))
    for (const sessionId of this.sessions.keys()) retained.add(sessionId)
    for (const sessionId of this.addresses.keys()) retained.add(sessionId)
    return retained
  }

  /**
   * Forget one engagement that no retained identity holds.
   * @param sessionId - identity whose engagement may be dropped.
   * @param retained - identities from {@link retainedIds} for the caller's snapshot.
   */
  private pruneEngagement(sessionId: SessionId, retained: ReadonlySet<SessionId>): void {
    if (!retained.has(sessionId)) this.engagedSessions.delete(sessionId)
  }

  /** Record one Session as viewed (most recent last), bounding resident history state. */
  private markViewed(sessionId: SessionId): void {
    const previous = this.viewedSessions.indexOf(sessionId)
    if (previous !== -1) this.viewedSessions.splice(previous, 1)
    this.viewedSessions.push(sessionId)
    this.releaseStaleSessionState()
  }

  /**
   * Release history projection values for viewed Sessions past the resident limit.
   * A Session still mounted here (or a provisional blank) keeps everything; an evicted
   * one keeps only the keys its list row reads, so reopening it refetches the rest.
   */
  private releaseStaleSessionState(): void {
    let resident = this.viewedSessions.length
    for (const sessionId of [...this.viewedSessions]) {
      if (resident <= RESIDENT_SESSION_STATE_LIMIT) break
      if (this.sessions.has(sessionId) || this.provisional.has(sessionId)) continue
      this.viewedSessions.splice(this.viewedSessions.indexOf(sessionId), 1)
      this.projectionStores.get(sessionId)?.retainOnly(LIST_ROW_STATE_KEYS)
      this.projectionLoads.delete(sessionId)
      resident -= 1
    }
    this.releaseUnrenderedSessions()
  }

  /**
   * Release the least recently viewed Session instances that no view subscribes to.
   * A released instance is rebuilt by the next `get`, which refetches its window from the Host.
   */
  private releaseUnrenderedSessions(): void {
    if (this.releasingSessions) return
    const unrendered = this.viewedSessions.filter(sessionId => {
      const session = this.sessions.get(sessionId)
      // A scoped instance is held by a view that may not have subscribed yet; releasing it leaves that view on a
      // disposed Session whose history never opens (a blank transcript after a restore burst).
      if (session === undefined || session.retainedOrSubscribed) return false
      return !this.provisional.has(sessionId) && !this.engagedSessions.has(sessionId)
    })
    const surplus = unrendered.length - RESIDENT_UNMOUNTED_SESSION_LIMIT
    if (surplus <= 0) return
    this.releasingSessions = true
    try {
      for (const sessionId of unrendered.slice(0, surplus)) {
        const session = this.sessions.get(sessionId)
        if (session !== undefined) void this.drop(sessionId, session)
      }
    } finally {
      this.releasingSessions = false
    }
  }

  /** Resident per-session projection store (create-on-demand; outlives instantiation). */
  private projectionStore(sessionId: SessionId): ProjectionValueStore {
    let store = this.projectionStores.get(sessionId)
    if (store === undefined) {
      store = new ProjectionValueStore()
      const projections = store
      store.subscribeAny(() => {
        // Newer history or control metadata corrects a resident Session's stale list hint.
        if (projections.values().sessionListMetadata?.blank === false) {
          this.sessions.get(sessionId)?.handleBlank(false)
        }
        this.notifier.markDirty()
      })
      this.projectionStores.set(sessionId, store)
    }
    return store
  }

  /**
   * Read projections without starting migration; retry failed or migration-deferred reads.
   * @param sessionId - Session to inspect without opening its conversation.
   * @returns completion of the current or newly started read.
   */
  refreshProjections(sessionId: SessionId): Promise<void> {
    // Local blanks have no Host projection document. Reconnect must not address them either.
    if (this.provisional.get(sessionId)?.kind === 'deferred') return Promise.resolve()
    const existing = this.projectionInflight.get(sessionId)
    if (existing !== undefined) return existing.promise
    if (this.projectionLoads.get(sessionId)?.state === 'ready') return Promise.resolve()
    const controller = new AbortController()
    const store = this.projectionStore(sessionId)
    const initialValues = store.values()
    this.projectionLoads.set(sessionId, { state: 'loading', error: null })
    this.notifier.markDirty()
    const operation = (async () => {
      try {
        const result = await this.remote.session.projections({ sessionId }, controller.signal)
        if (controller.signal.aborted) return
        if (result.ok) {
          const value = result.value
          if (value !== null) {
            switch (value.kind) {
              case 'sequenced':
                store.seed({ values: value.values, asOfSeq: sessionSeqCursor(value.asOfSeq) })
                break
              case 'migration-required':
                store.applyCached(value.values)
                break
              default:
                assertNever(value, 'session projections result')
            }
          } else if (store.values() === initialValues) {
            // A later frame proves existence independently of an earlier missing read.
            store.clear()
          }
          this.projectionLoads.set(sessionId, {
            state: value?.kind === 'migration-required' ? 'migration-required' : 'ready',
            error: null,
          })
        } else {
          this.projectionLoads.set(sessionId, { state: 'error', error: result.error })
        }
      } catch (error: unknown) {
        if (controller.signal.aborted) return
        if (!isRemoteFailure(error)) throw error
        this.projectionLoads.set(sessionId, { state: 'error', error })
      } finally {
        if (!controller.signal.aborted) {
          this.projectionInflight.delete(sessionId)
          this.notifier.markDirty()
        }
      }
    })()
    this.projectionInflight.set(sessionId, { promise: operation, controller })
    return operation
  }

  // ---- List API ----

  /** Full refresh via session.list (single-flight within one Host generation). */
  refreshList(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    const inFlight = this.list.flight
    if (inFlight !== null) return inFlight.promise
    this.cancelListRetry()
    const completion = Promise.withResolvers<void>()
    const flight: ListFlight = { promise: completion.promise, mutations: [] }
    const mutations = flight.mutations
    const established = this.summaries
    const phase = this.list.phase
    this.list = { state: 'loading', phase, error: null, flight }
    this.notifier.markDirty()
    void (async () => {
      let failure: RemoteFailure | null = null
      let crashed = false
      try {
        let result = await listSessions(this.remote.session, LIST_PROJECTIONS)
        // A Host older than this fork rejects the unknown field; retry the historical full read.
        if (!result.ok) result = await listSessions(this.remote.session)
        if (this.list.flight !== flight) return
        if (!result.ok) {
          failure = result.error
          return
        }
        const baseline: SessionSummary[] = phase === 'pending'
          ? [...result.value.items]
          : mergeOrderedBaseline(established, result.value.items, summary => summary.sessionId)
        // A removal supersedes running observed in the pull, including after re-addition.
        const removedSincePull = new Set<SessionId>()
        for (const mutation of mutations) {
          if (mutation.kind === 'remove') removedSincePull.add(mutation.sessionId)
        }
        for (const s of result.value.items) {
          this.hostKnown.add(s.sessionId)
          if (!s.blank) this.hostNonblank.add(s.sessionId)
        }
        for (const s of baseline) {
          if (s.running && !removedSincePull.has(s.sessionId)) this.engagedSessions.add(s.sessionId)
        }
        const summaries = [...this.provisional.values()].reduce(
          (rows, record) => record.summary === null
            ? rows
            : applyMutation(rows, { kind: 'placeholder', summary: record.summary }),
          mutations.reduce(applyMutation, baseline),
        )
        this.summaries = summaries
        // A full list can remove identities without a removal frame.
        const retained = this.retainedIds(summaries)
        for (const sessionId of this.engagedSessions) this.pruneEngagement(sessionId, retained)
        this.list = { state: 'idle', phase: 'ready', error: null, flight }
        // Resident Sessions and list rows share one display blank, reconciled with the metadata projection.
        for (const s of this.summaries) {
          const session = this.sessions.get(s.sessionId)
          if (session === undefined) continue
          session.handleBlank(this.effectiveBlank(s))
          session.handleRunning(s.running)
        }
        // Land each row's projection block in the per-session value store
        // (cold titles surface without opening the session). A list block is
        // partial — only the keys its source holds — so an absent key never
        // clears; how the present keys merge depends on the block's kind.
        for (const s of result.value.items) {
          if (s.projections !== undefined) this.applyListBlock(s.sessionId, s.projections)
        }
      } catch (error) {
        if (!isRemoteFailure(error)) {
          crashed = true
          completion.reject(error)
          return
        }
        if (this.list.flight !== flight) return
        failure = error
      } finally {
        if (this.list.flight === flight) {
          this.list = failure !== null
            ? { ...this.list, state: 'error', error: failure, flight: null }
            : crashed
              ? { ...this.list, state: 'idle', flight: null }
              : { ...this.list, flight: null }
          if (failure === null) this.listFailures = 0
          else this.scheduleListRetry()
          this.notifier.markDirty()
        }
        completion.resolve()
      }
    })()
    return completion.promise
  }

  /**
   * Re-pull a failed list now (the page learned the Host answers again) instead of at the next retry.
   * @returns completion of the pull, or at once when the list is not in error.
   */
  retryFailedList(): Promise<void> {
    if (this.list.state !== 'error') return Promise.resolve()
    return this.refreshList()
  }

  private scheduleListRetry(): void {
    if (this.disposed) return
    this.cancelListRetry()
    const delay = LIST_RETRY_DELAYS_MS[Math.min(this.listFailures, LIST_RETRY_DELAYS_MS.length - 1)]
    this.listFailures += 1
    this.listRetry = setTimeout(() => {
      this.listRetry = undefined
      void this.refreshList()
    }, delay)
  }

  private cancelListRetry(): void {
    if (this.listRetry === undefined) return
    clearTimeout(this.listRetry)
    this.listRetry = undefined
  }

  /**
   * Search visible session message content without adding transient query
   * state to the list snapshot.
   * @param query - non-blank literal phrase.
   * @param signal - cancellation for superseded UI queries.
   * @returns the Host result or a folded transport error.
   */
  async search(
    query: string,
    signal: AbortSignal,
  ): Promise<RemoteResult<{ items: SessionSearchResultItem[]; hasMore: boolean }>> {
    const result = await this.remote.session.search({ query }, signal)
    if (!result.ok) return result
    return {
      ok: true,
      value: {
        items: [...result.value.items],
        hasMore: result.value.hasMore,
      },
    }
  }

  /**
   * Contract session.create; on success merge into summaries immediately (no
   * wait for the next refresh). A created session is blank by definition
   * (entity birth precedes the first message).
   * @param opts - target workspace or working directory, an optional blank Session to reuse, and an optional Agent preset.
   * @returns the create result, naming the Session the Host created or reused.
  */
  async create(
    opts: {
      workspaceId?: WorkspaceId
      cwd?: string
      sessionId?: SessionId
      agentPreset?: string
    } = {},
  ): Promise<RemoteResult<{ sessionId: SessionId }>> {
    const shared = {
      ...(opts.sessionId === undefined ? {} : { sessionId: opts.sessionId }),
      ...(opts.agentPreset === undefined ? {} : { agentPreset: opts.agentPreset }),
    }
    const payload = opts.workspaceId !== undefined
      ? { workspaceId: opts.workspaceId, ...shared }
      : { ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }), ...shared }
    const result = await this.remote.session.create(payload)
    if (result.ok) {
      this.hostKnown.add(result.value.sessionId)
      this.recordMutation({ kind: 'placeholder', summary: { agentAvailable: true,
        sessionId: result.value.sessionId, updatedAt: Date.now(), running: false, blank: true,
        ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
      } })
    } else {
      const publishedSessionId = workspaceAttachSessionId(result.error)
      // Publication precedes attachment. The error's id is a real Session,
      // so expose it immediately as Ungrouped while the caller keeps the
      // prompt buffer and decides whether to retry attachment.
      if (publishedSessionId !== undefined) {
        this.recordMutation({ kind: 'placeholder', summary: { agentAvailable: true,
          sessionId: publishedSessionId,
          updatedAt: Date.now(),
          running: false,
          blank: true,
        } })
      }
    }
    return result
  }

  /**
   * Record the row a Session will occupy before the Host answers, so a caller
   * may navigate to, retain and type into it immediately.
   * @param opts - the blank Session to reuse, or nothing to mint a fresh identity.
   * @returns the identity now addressable through the list.
   */
  beginProvisional(opts: { readonly cwd?: string; readonly sessionId?: SessionId } = {}): SessionId {
    const sessionId = opts.sessionId ?? brandString<SessionId>(`session-${randomUUID()}`)
    const summary: SessionSummary = {
      agentAvailable: true,
      sessionId,
      updatedAt: Date.now(),
      running: false,
      blank: true,
      ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
    }
    this.provisional.set(sessionId, { kind: 'row', summary })
    this.recordMutation({ kind: 'placeholder', summary })
    return sessionId
  }

  /**
   * Settle a provisional row through `create`, dropping it on refusal, and keep
   * its creation promise addressable until it settles.
   * @param sessionId - the provisional identity.
   * @param opts - the creation request; its `sessionId` is the provisional identity.
   * @returns the Host's create result.
   */
  settleProvisional(
    sessionId: SessionId,
    opts: { workspaceId?: WorkspaceId; cwd?: string; agentPreset?: string },
  ): Promise<RemoteResult<{ sessionId: SessionId }>> {
    const summary = this.provisional.get(sessionId)?.summary ?? null
    const settled = this.create({ ...opts, sessionId }).then((result) => {
      this.provisional.delete(sessionId)
      const created = result.ok ? result.value.sessionId : undefined
      if (created !== sessionId) this.recordMutation({ kind: 'remove', sessionId })
      return result
    }, (error: unknown) => {
      this.provisional.delete(sessionId)
      this.recordMutation({ kind: 'remove', sessionId })
      throw error
    })
    const observable = settled.then(result => result.ok
      ? result.value.sessionId
      : Promise.reject(new Error(`session create failed: ${result.error.code}: ${result.error.message}`)))
    this.provisional.set(sessionId, { kind: 'creating', summary, creation: observable })
    // The caller may not await the handle; an unobserved rejection must not surface as unhandled.
    void observable.catch(() => undefined)
    return settled
  }

  /** Install a local blank's success gate before any scope can open or issue RPCs. */
  deferCreation(sessionId: SessionId, created: Promise<SessionId>, beforeRpc: (signal?: AbortSignal) => Promise<void>): void {
    const summary = this.provisional.get(sessionId)?.summary ?? null
    this.provisional.set(sessionId, { kind: 'deferred', summary, creation: created, beforeRpc })
  }

  /** Drop only the provisional overlay; the created Host row and unsent metadata remain. */
  finishDeferred(sessionId: SessionId): void {
    this.provisional.delete(sessionId)
    this.notifier.markDirty()
  }

  /** Forget an abandoned empty local identity without addressing the Host. */
  discardDeferred(sessionId: SessionId): void {
    if (this.provisional.get(sessionId)?.kind !== 'deferred') return
    this.provisional.delete(sessionId)
    this.recordMutation({ kind: 'remove', sessionId })
  }

  /** Host-only evidence: first-send optimism is deliberately excluded. */
  draftEvidence(): { nonblank: ReadonlySet<SessionId>; hostIds: ReadonlySet<SessionId> } {
    const nonblank = new Set(this.hostNonblank)
    for (const [id, store] of this.projectionStores) {
      if (store.values().sessionListMetadata?.blank === false) nonblank.add(id)
    }
    return { nonblank, hostIds: this.hostKnown }
  }

  /**
   * Creation still in flight for a provisional identity.
   * @param sessionId - any identity; non-provisional ones report undefined.
   * @returns the settling identity, or undefined once creation finished.
   */
  creationFor(sessionId: SessionId): Promise<SessionId> | undefined {
    const record = this.provisional.get(sessionId)
    return record === undefined || record.kind === 'row' ? undefined : record.creation
  }

  /**
   * Contract session.fork; on success merge the child into summaries
   * immediately (same synchronous-addressability guarantee as create).
   * Blankness starts provisionally true so the authoritative Host summary can
   * preserve it or lower it after an exact cut before the first `turn/start`;
   * the fork has no durable source relationship. A child published before Workspace
   * attachment fails is also reconciled into the list.
   * @param opts - source session, optional exact inclusive boundary seq, and permission to start migration.
   * @returns the fork result (the child session id).
   */
  async fork(
    opts: { sessionId: SessionId; atSeq?: SessionSeq; allowMigration?: boolean },
  ): Promise<RemoteResult<{ sessionId: SessionId }>> {
    const source = this.summaries.find(s => s.sessionId === opts.sessionId)
    const result = await this.remote.session.fork({
      sessionId: opts.sessionId,
      ...opts.atSeq === undefined ? {} : { atSeq: opts.atSeq },
      ...opts.allowMigration === undefined ? {} : { allowMigration: opts.allowMigration },
    })
    const childId = result.ok
      ? result.value.sessionId
      : workspaceAttachSessionId(result.error)
    if (childId !== undefined) {
      this.recordMutation({ kind: 'placeholder', summary: { agentAvailable: true,
        sessionId: childId, updatedAt: Date.now(), running: false, blank: true,
        ...(source?.cwd !== undefined ? { cwd: source.cwd } : {}),
      } })
    }
    return result
  }

  /**
   * Rename a Session and update its title projection without opening its history.
   * @param sessionId - Session to rename.
   * @param title - raw title text for Host normalization.
   * @returns the accepted title and event position, or the Remote failure.
   */
  async rename(sessionId: SessionId, title: string): Promise<RemoteResult<SessionRenameValue>> {
    const result = await this.remote.session.rename({ sessionId, title })
    if (result.ok) {
      this.projectionStore(sessionId).apply('title', result.value.title, SessionSeq(result.value.seq))
    }
    return result
  }

  /**
   * Merge a Host summary, replacing live state and filling missing metadata.
   * Local create/fork placeholders only fill metadata on an existing row.
   */
  private mergeSummary(summary: SessionSummary): void {
    this.recordMutation({ kind: 'upsert', summary })
  }

  /** Apply immediately and retain for replay when a list response is in flight. */
  private recordMutation(mutation: SessionListMutation): void {
    if (this.disposed) return
    this.list.flight?.mutations.push(mutation)
    this.summaries = applyMutation(this.summaries, mutation)
    this.notifier.markDirty()
  }

  // ---- Subscription API (for useSessionList) ----

  /**
   * uSES subscription entry for useSessionList.
   * @param listener - change callback.
   * @returns the unsubscribe function.
   */
  subscribe(listener: () => void): () => void {
    return this.notifier.subscribe(listener)
  }

  /**
   * Cached list snapshot (rebuilt lazily when dirty with no listeners).
   * @returns the cached reference (stable until the next flush).
   */
  getListSnapshot(): SessionListSnapshot {
    this.notifier.ensureFresh()
    return this.listSnapshotCache
  }

  /**
   * Read cached projection values for a Session that may exist only in a loaded subagent catalog.
   * @param sessionId - Session whose control or history baseline supplied projections.
   * @returns current values, or undefined before any projection store exists.
   */
  projectionValues(sessionId: SessionId): Readonly<Partial<SessionProjectionMap>> | undefined {
    return this.projectionStores.get(sessionId)?.values()
  }

  // ---- Live control and Host-event sinks ----

  /**
   * Apply a complete control baseline or one later per-event projection frame.
   * @param frame - baseline or live per-event projection change from Session Controller.
   */
  handleControlFrame(frame: SessionControlValueFrame): void {
    if (frame.type === 'baseline') {
      this.replaceControlBaseline(frame.value)
      return
    }
    const store = this.projectionStore(frame.sessionId)
    const seq = SessionSeq(frame.seq)
    for (const change of frame.changes) store.apply(change.key, change.val, seq)
    this.notifier.markDirty()
  }

  private replaceControlBaseline(baseline: SessionControlBaseline): void {

    for (const [sessionId, block] of Object.entries(baseline.projections)) {
      const store = this.projectionStore(sessionId as SessionId)
      const asOfSeq = sessionSeqCursor(block.asOfSeq)
      store.seed({ ...block, asOfSeq })
    }
    this.notifier.markDirty()
  }

  /**
   * Apply one Session-list addition forwarded through `ctx.remote.$on`.
   * @param summary - current Host summary for the added Session.
   */
  handleSessionAdded(summary: SessionSummary): void {
    this.hostKnown.add(summary.sessionId)
    if (!summary.blank) this.hostNonblank.add(summary.sessionId)
    this.mergeSummary(summary)
    if (!this.disposed && summary.running) this.engagedSessions.add(summary.sessionId)
    this.sessions.get(summary.sessionId)?.handleBlank(this.effectiveBlank(summary))
    if (summary.projections !== undefined) this.applyListBlock(summary.sessionId, summary.projections)
  }

  /**
   * Merge one list-surface projection block by the sequence space it declares.
   * A `sequenced` block came from the Host's live registry for an attached
   * Session, so each key lands under higher-seq-wins against that Session's
   * baselines and frames. A `cached` block was viewed from the persisted
   * checkpoint by a header-only listing: its watermark is not comparable with
   * this connection's seqs, so it only fills keys no sequenced row holds.
   */
  private applyListBlock(sessionId: SessionId, block: SessionProjectionHints): void {
    const store = this.projectionStore(sessionId)
    switch (block.kind) {
      case 'sequenced': {
        const seq = sessionSeqCursor(block.asOfSeq)
        for (const [key, value] of Object.entries(block.values)) store.apply(key, value, seq)
        return
      }
      case 'cached':
        store.applyCached(block.values)
        return
      default:
        assertNever(block.kind, 'session list projection block kind')
    }
  }

  /**
   * Apply one Session removal forwarded through `ctx.remote.$on`.
   * @param sessionId - removed Session identity.
   */
  handleSessionRemoved(sessionId: SessionId): void {
    this.hostKnown.delete(sessionId)
    this.hostNonblank.delete(sessionId)
    const durableSubagent = this.subagentAddress(sessionId) !== undefined
      || this.summaries.some(summary => summary.sessionId === sessionId && summary.origin === 'subagent')
    this.recordMutation(durableSubagent
      ? { kind: 'status', sessionId, running: false, agentAvailable: false }
      : { kind: 'remove', sessionId })
    if (durableSubagent) this.sessions.get(sessionId)?.handleRunning(false)
    else this.sessions.get(sessionId)?.handleRemoved()
    const catalog = this.projectionStores.get(sessionId)?.values().subagentCatalog
    if (!durableSubagent && (catalog === undefined || catalog.length === 0)) {
      this.projectionStores.delete(sessionId)
    }
    this.pruneEngagement(sessionId, this.retainedIds(this.summaries))
    this.projectionInflight.get(sessionId)?.controller.abort()
    this.projectionInflight.delete(sessionId)
    this.projectionLoads.delete(sessionId)
  }

  /**
   * Apply one live Agent running-state change.
   * @param sessionId - Session whose Agent state changed.
   * @param running - current Agent running state.
   */
  handleSessionStatus(sessionId: SessionId, running: boolean): void {
    if (!this.disposed && running) this.engagedSessions.add(sessionId)
    this.recordMutation({ kind: 'status', sessionId, running, agentAvailable: true })
    this.sessions.get(sessionId)?.handleRunning(running)
  }

  /**
   * Advance Session-list activity from one user-authored durable message.
   * @param sessionId - Session whose activity changed.
   * @param updatedAt - durable message timestamp.
   */
  handleSessionActivity(sessionId: SessionId, updatedAt: number): void {
    this.recordMutation({ kind: 'activity', sessionId, updatedAt })
  }

  /**
   * Surface one live Agent failure on an already-materialized Session.
   * @param sessionId - Session whose Agent failed.
   * @param message - caller-visible failure description.
   */
  handleSessionError(sessionId: SessionId, message: string): void {
    this.sessions.get(sessionId)?.handleAgentError(message)
  }

  /**
   * Repair one re-established Host-event generation with queryable baselines.
   * Discard old projection cuts before new queries, including cold Sessions
   * absent from the process-local control baseline, but keep each row's list
   * values as cached rows until the new baseline replaces them: a failed pull
   * must not turn titled threads into untitled drafts.
   * Opened Session follow streams resume independently through API Gateway.
   */
  handleConnected(): void {
    for (const store of this.projectionStores.values()) store.demoteToCached(LIST_ROW_STATE_KEYS)
    this.listFailures = 0
    // Dropping the flight fences the stale pass out of every write; the pull restarts below.
    this.list = { ...this.list, flight: null }
    void this.refreshList()
    const parents = new Set(this.projectionLoads.keys())
    for (const id of this.sessions.keys()) {
      const address = this.addresses.get(id)
      if (address !== undefined) parents.add(address.parentSessionId)
    }
    for (const { controller } of this.projectionInflight.values()) controller.abort()
    this.projectionInflight.clear()
    this.projectionLoads.clear()
    for (const parentSessionId of parents) void this.refreshProjections(parentSessionId)
  }

  private titledSummary(summary: SessionSummary): TitledSessionSummary {
    // List rows read the generic 'title' projection key (host-computed unit
    // value; there is no dedicated title frame).
    const projectionStore = this.projectionStores.get(summary.sessionId)
    const title = projectionStore?.get('title')
    const projectionValues = projectionStore?.values()
    const metadata = projectionValues?.sessionListMetadata
    return {
      ...summary,
      // Cached list hints can precede a history opening or control update.
      blank: this.effectiveBlank(summary) && metadata?.blank !== false,
      updatedAt: Math.max(summary.updatedAt, metadata?.lastPromptAt ?? 0),
      ...(typeof title === 'string' && title !== '' ? { title } : {}),
      ...(projectionValues === undefined ? {} : { projectionValues }),
    }
  }

  /**
   * A projection frame for one Session leaves every other row's inputs untouched. While the summaries are the ones
   * the cached rows were flattened from, rebuild only rows whose projection values or blank evidence moved, instead
   * of re-merging and re-flattening the whole catalog (thousands of rows, several times per running turn).
   * @returns the updated rows in the cached order, or undefined when the order or lineage may have changed.
   */
  private patchListItems(summaryById: ReadonlyMap<SessionId, SessionSummary>): SessionListEntry[] | undefined {
    if (this.itemsSource !== this.summaries || this.itemsCache.length !== this.summaries.length) return undefined
    return this.itemsCache.map((previous) => {
      const summary = summaryById.get(previous.sessionId)
      const inputs = this.entryInputs.get(previous)
      if (summary === undefined || inputs === undefined) return this.rowEntry(previous, summary)
      const values = this.projectionStores.get(summary.sessionId)?.values()
      const blank = this.effectiveBlank(summary)
      if (inputs.values === values && inputs.blank === blank) return previous
      return this.rowEntry(previous, summary)
    })
  }

  private rowEntry(previous: SessionListEntry, summary: SessionSummary | undefined): SessionListEntry {
    if (summary === undefined) return previous
    const { agentAvailable: _agentAvailable, ...row } = this.titledSummary(summary)
    return { ...row, depth: previous.depth }
  }

  private recordEntryInputs(entry: SessionListEntry, summary: SessionSummary | undefined): void {
    if (summary === undefined) return
    this.entryInputs.set(entry, {
      values: this.projectionStores.get(entry.sessionId)?.values(),
      blank: this.effectiveBlank(summary),
    })
  }

  private buildListSnapshot(): SessionListSnapshot {
    const summaryById = new Map<SessionId, SessionSummary>()
    for (const summary of this.summaries) summaryById.set(summary.sessionId, summary)
    const fresh = this.patchListItems(summaryById) ?? flattenLineage(this.summaries.map(summary => this.titledSummary(summary)))
    this.itemsSource = this.summaries
    const items = fresh.map((entry) => {
      const prev = this.entryCache.get(entry.sessionId)
      if (
        prev !== undefined && prev.updatedAt === entry.updatedAt && prev.running === entry.running
        && prev.blank === entry.blank
        && prev.parentSessionId === entry.parentSessionId && prev.cwd === entry.cwd
        && prev.origin === entry.origin && prev.title === entry.title && prev.depth === entry.depth
        && prev.formatStatus === entry.formatStatus
        && prev.mirroredRuntimeId === entry.mirroredRuntimeId
        && prev.projectionValues === entry.projectionValues
      ) {
        this.recordEntryInputs(prev, summaryById.get(prev.sessionId))
        return prev
      }
      this.entryCache.set(entry.sessionId, entry)
      this.recordEntryInputs(entry, summaryById.get(entry.sessionId))
      return entry
    })
    const itemIds = new Set(items.map(entry => entry.sessionId))
    for (const id of this.entryCache.keys()) {
      if (!itemIds.has(id)) this.entryCache.delete(id)
    }
    const sameOrder = items.length === this.itemsCache.length && items.every((e, i) => e === this.itemsCache[i])
    if (!sameOrder) this.itemsCache = items
    return {
      items: this.itemsCache,
      state: this.list.state,
      phase: this.list.phase,
      error: this.list.error,
      projectionsBySession: Object.fromEntries([...this.projectionStores].map(([sessionId, store]) => [
        sessionId,
        { values: store.values(), state: 'idle', error: null, ...this.projectionLoads.get(sessionId) },
      ])),
    }
  }
}

/** Apply one list mutation without deriving display order. */
function applyMutation(summaries: readonly SessionSummary[], mutation: SessionListMutation): SessionSummary[] {
  switch (mutation.kind) {
    case 'upsert':
    case 'placeholder': {
      const existing = summaries.find(summary => summary.sessionId === mutation.summary.sessionId)
      if (existing === undefined) return [mutation.summary, ...summaries]
      const { mirroredRuntimeId: _mirroredRuntimeId, ...withoutMirror } = existing
      const filled: SessionSummary = {
        ...(mutation.kind === 'upsert' ? withoutMirror : existing),
        // Blank only lowers: a stale true (session-added racing the local
        // first send) never re-hides an already-surfaced session.
        blank: existing.blank && mutation.summary.blank,
        ...(mutation.kind === 'upsert' ? {
          agentAvailable: mutation.summary.agentAvailable,
          running: mutation.summary.running,
          ...(mutation.summary.formatStatus === undefined ? {} : { formatStatus: mutation.summary.formatStatus }),
          ...(mutation.summary.mirroredRuntimeId === undefined ? {} : { mirroredRuntimeId: mutation.summary.mirroredRuntimeId }),
        } : {}),
        ...(existing.cwd === undefined && mutation.summary.cwd !== undefined ? { cwd: mutation.summary.cwd } : {}),
        ...(existing.parentSessionId === undefined && mutation.summary.parentSessionId !== undefined
          ? { parentSessionId: mutation.summary.parentSessionId } : {}),
        ...(existing.origin === undefined && mutation.summary.origin !== undefined
          ? { origin: mutation.summary.origin } : {}),
      }
      if (filled.cwd === existing.cwd && filled.parentSessionId === existing.parentSessionId
        && filled.origin === existing.origin && filled.blank === existing.blank
        && filled.agentAvailable === existing.agentAvailable && filled.running === existing.running
        && filled.formatStatus === existing.formatStatus
        && filled.mirroredRuntimeId === existing.mirroredRuntimeId
      ) return [...summaries]
      return summaries.map(summary => summary.sessionId === mutation.summary.sessionId ? filled : summary)
    }
    case 'remove':
      return summaries.filter(summary => summary.sessionId !== mutation.sessionId)
    case 'status':
      // Running converts display state; it does not establish durable history.
      return summaries.map(summary => summary.sessionId === mutation.sessionId
        && (summary.running !== mutation.running
          || summary.agentAvailable !== mutation.agentAvailable || (mutation.running && summary.blank))
        ? { ...summary, running: mutation.running, agentAvailable: mutation.agentAvailable, blank: summary.blank && !mutation.running }
        : summary)
    case 'activity':
      return summaries.map(summary => summary.sessionId === mutation.sessionId
        && mutation.updatedAt > summary.updatedAt
        ? { ...summary, updatedAt: mutation.updatedAt }
        : summary)
    case 'engaged':
      return summaries.map(summary => summary.sessionId === mutation.sessionId && summary.blank
        ? { ...summary, blank: false }
        : summary)
  }
}

/** Temporary source-plane bridge while the Host contract and client project build independently. */
function workspaceAttachSessionId(error: RemoteFailure): SessionId | undefined {
  return error.code === 'session/workspace-attach-failed' ? error.details.sessionId : undefined
}
