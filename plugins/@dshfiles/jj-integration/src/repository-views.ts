import type { Workspace } from '@deepseek-ai/dsh-workspace'
import {
  Cache,
  Clock,
  Context,
  Duration,
  Effect,
  Exit,
  Fiber,
  FiberSet,
  FileSystem,
  Layer,
  Option,
  Path,
  Stream,
  SubscriptionRef,
  SynchronizedRef,
} from 'effect'
import type { RepositoryView, ThreadView } from './api.js'
import type { HostCallFailed, ThreadWorkspaceError } from './errors.js'
import { SessionReads, WorkspaceRegistry, type SessionActivityMap } from './host-edges-promise.js'
import { IntegrationAttribution } from './integration-attribution.js'
import { IntegrationRequests } from './integration-requests.js'
import { IsolatedSessions } from './isolated-sessions.js'
import { JjSettings } from './jj-settings.js'
import { ProjectBookmarks } from './project-bookmarks.js'
import { SessionActivity } from './session-activity.js'
import { ThreadIntegrationModel } from './thread-integration-state.js'
import { ThreadRebaseEligibilityModel } from './thread-rebase-eligibility.js'
import { ThreadWorkspaces, type ThreadStatus } from './thread-workspaces.js'
import type { ThreadLocation } from './thread-workspace-model.js'

/**
 * A repository scan costs a few `jj` processes per repository, while the New thread screen and the
 * sidebar ask for it. Every layer is cached and every scan is single-flight: a poll storm shares one scan instead of
 * pinning one browser connection per caller, and a mutation is the only thing that reads them all again. A registered
 * folder's repository and workspace identity never change, so it outlives the statuses that do.
 */
const LOCATION_TTL = Duration.minutes(30)
/**
 * Locations filled by one scan would all expire together, and the scan after that pays one `jj root` per registered
 * folder at once (70-80 live); each folder's own offset in this window spreads them out.
 */
const LOCATION_TTL_SPREAD_SECONDS = 15 * 60
const THREAD_STATUS_TTL = Duration.seconds(30)
/**
 * A git repository has no operation log, so its reads are keyed on the mtimes of the directories git renames refs, HEADs
 * and indexes into (see `gitRevision`). That key moves on every commit, checkout, branch update, fetch and `git add`;
 * unstaged edits move nothing, exactly like a jj working copy that no command has snapshotted. The TTL only bounds how
 * long such an edit can go unseen. A short one re-ran four git processes per thread worktree per scan: 33 worktrees
 * made about 130 Host forks a minute (2026-12-05, 2 GB Host, each fork blocking the event loop 100-250 ms).
 */
const GIT_THREAD_STATUS_TTL = Duration.minutes(5)
const REPOSITORY_VIEW_TTL_MS = 60_000
/** A few `jj` reads per repository, so repositories are scanned a bounded few at a time. */
const REPOSITORY_SCAN_CONCURRENCY = 4
/** One `jj` process each, and the scan runs while the user is working. */
const LOCATE_CONCURRENCY = 8
const MAX_LOCATIONS = 4_096
const MAX_STATUS_REPOSITORIES = 256

/** FNV-1a with a final mix: sibling folders (`thread-a…`, `thread-b…`) land far apart in the window. */
const locationOffsetSeconds = (target: string): number => {
  let hash = 0x81_1c_9d_c5
  for (const character of target) hash = Math.imul(hash ^ (character.codePointAt(0) ?? 0), 0x01_00_01_93) >>> 0
  hash = Math.imul(hash ^ (hash >>> 16), 0x85_eb_ca_6b) >>> 0
  return ((hash ^ (hash >>> 13)) >>> 0) % LOCATION_TTL_SPREAD_SECONDS
}

export interface ThreadCaller {
  readonly fromAgent: boolean
  readonly sessionId: string | undefined
}

export interface LocatedWorkspace {
  readonly workspace: Workspace
  readonly location: Option.Option<ThreadLocation>
}

export type ScanError = HostCallFailed | ThreadWorkspaceError

/** One repository a scan named, with the thread workspaces it holds. */
export interface ScannedRepository {
  readonly repoRoot: string
  readonly paths: readonly string[]
}

export interface RepositoriesSnapshot {
  readonly repositories: RepositoryView[]
  readonly refreshing: boolean
  readonly refreshFailed: boolean
}

interface ViewsState {
  readonly cached: { readonly value: readonly RepositoryView[]; readonly at: number } | undefined
  readonly invalidated: boolean
  readonly failedAt: number | undefined
  readonly generation: number
  readonly scan: Fiber.Fiber<readonly RepositoryView[], ScanError> | undefined
}

interface ScanStart {
  readonly started: boolean
  readonly fiber: Fiber.Fiber<readonly RepositoryView[], ScanError>
}

export class RepositoryViews extends Context.Service<
  RepositoryViews,
  {
    /** The repository a registered folder belongs to; a folder outside jj is a cached miss. */
    readonly location: (path: string) => Effect.Effect<Option.Option<ThreadLocation>, ThreadWorkspaceError>
    readonly bestEffortLocation: (path: string) => Effect.Effect<Option.Option<ThreadLocation>>
    readonly forgetLocation: (path: string) => Effect.Effect<void>
    /** Registered workspaces whose folders still exist, each with its repository. */
    readonly locatedWorkspaces: Effect.Effect<readonly LocatedWorkspace[], HostCallFailed>
    /** The last scan, refreshing in the background when it is stale. */
    readonly snapshot: Effect.Effect<RepositoriesSnapshot>
    /** The last scan as it is, never starting one: for reads polled often enough that a refresh would cost jj processes. */
    readonly cached: Effect.Effect<readonly RepositoryView[]>
    /** Start a scan; false when one is already running. */
    readonly startRefresh: Effect.Effect<boolean>
    /** A fresh scan, shared with any scan already running. */
    readonly list: Effect.Effect<readonly RepositoryView[], ScanError>
    /** Forget the assembled views only, e.g. after a change to queued integrations. */
    readonly invalidateViews: Effect.Effect<void>
    /** Forget views, thread statuses and the Session activity they were judged on, after a jj mutation. */
    readonly invalidate: Effect.Effect<void>
    /** The repositories of the last scan, each time a scan lands: what the repository watch follows. */
    readonly scanned: Stream.Stream<readonly ScannedRepository[]>
    /**
     * Put a thread read just now in place of its entry in the last scan (round three item 28). After a land, the scan
     * the invalidation starts takes seconds; until it lands, the thread list's refetch would read "1 to land".
     */
    readonly replaceThread: (thread: ThreadView) => Effect.Effect<void>
    readonly threadView: (input: {
      readonly status: ThreadStatus
      readonly workspace: Workspace | undefined
      readonly archived: ReadonlySet<string>
      readonly activity: SessionActivityMap | undefined
      readonly caller?: ThreadCaller | undefined
      readonly viewer?: { readonly sessionId: string; readonly forkCutAt: number | undefined } | undefined
    }) => Effect.Effect<ThreadView>
    /** The thread at a located workspace, or undefined when it is not a thread. */
    readonly findThread: (input: {
      readonly location: ThreadLocation
      readonly includeActivity?: boolean | undefined
      /** The Session asking, so its own turn is not counted against the thread it wants to rebase. */
      readonly caller?: ThreadCaller | undefined
      /** The Session reading the view, so integration notices show only the lands its conversation knows about. */
      readonly viewerSessionId?: string | undefined
    }) => Effect.Effect<{ readonly repoRoot: string; readonly thread: ThreadView } | undefined, ScanError>
  }
>()('@dshfiles/jj-integration/RepositoryViews') {
  static readonly layer = Layer.effect(
    RepositoryViews,
    Effect.gen(function* () {
      const threads = yield* ThreadWorkspaces
      const projectBookmarks = yield* ProjectBookmarks
      const registry = yield* WorkspaceRegistry
      const sessions = yield* SessionReads
      const activity = yield* SessionActivity
      const requests = yield* IntegrationRequests
      const isolated = yield* IsolatedSessions
      const settings = yield* JjSettings
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const scans = yield* FiberSet.make<readonly RepositoryView[], ScanError>()

      /**
       * A registered workspace's location never moves, and most registered folders are not jj repositories at all:
       * caching the misses too keeps a store with dozens of workspaces from paying one `jj` process each per scan.
       */
      const locations = yield* Cache.makeWith(
        (target: string) =>
          threads.locate(target).pipe(
            Effect.map(Option.some),
            Effect.catchTag('NotARepository', () => Effect.succeed(Option.none<ThreadLocation>())),
          ),
        {
          capacity: MAX_LOCATIONS,
          timeToLive: (exit, target) => (Exit.isSuccess(exit) ? Duration.sum(LOCATION_TTL, Duration.seconds(locationOffsetSeconds(target))) : Duration.zero),
        },
      )
      /**
       * Keyed on the store's operation heads as well: an operation that lands is read at once instead of up to the TTL
       * later. Re-listing an unchanged repository after the TTL spawns nothing, since its jj reads are view reads cached
       * per operation head; the TTL only bounds how stale its files (rebase records, spares, deleted folders) can be.
       */
      const repoRootOf = (key: string) => key.slice(key.indexOf('\n') + 1)
      const statusTtl = (_exit: unknown, key: string) => (key.startsWith('git:') ? GIT_THREAD_STATUS_TTL : THREAD_STATUS_TTL)
      const statuses = yield* Cache.makeWith((key: string) => threads.list(repoRootOf(key)), {
        capacity: MAX_STATUS_REPOSITORIES,
        timeToLive: statusTtl,
      })
      const repositoryBookmarks = yield* Cache.makeWith((key: string) => threads.bookmarks(repoRootOf(key)), {
        capacity: MAX_STATUS_REPOSITORIES,
        timeToLive: statusTtl,
      })
      const repositoryRevisionOf = (repoRoot: string) =>
        fileSystem.readDirectory(path.join(repoRoot, '.jj', 'repo', 'op_heads', 'heads')).pipe(
          Effect.map(heads => `jj:${[...heads].sort().join(',')}`),
          Effect.catch(() => gitRevision(repoRoot)),
        )
      /** Where git renames HEAD, packed-refs, branch refs and each worktree's HEAD and index into place. */
      const gitRevision = Effect.fnUntraced(function* (repoRoot: string) {
        const common = path.join(repoRoot, '.git')
        const worktreeNames = yield* fileSystem.readDirectory(path.join(common, 'worktrees')).pipe(Effect.orElseSucceed(() => []))
        const watched = [
          common,
          path.join(common, 'refs', 'heads'),
          path.join(common, 'refs', 'heads', 'dsh'),
          path.join(common, 'refs', 'remotes', 'origin'),
          path.join(common, 'worktrees'),
          ...[...worktreeNames].sort().map(name => path.join(common, 'worktrees', name)),
        ]
        const stamps = yield* Effect.forEach(
          watched,
          target =>
            fileSystem.stat(target).pipe(
              Effect.map(info => String(Option.getOrElse(info.mtime, () => new Date(0)).getTime())),
              Effect.orElseSucceed(() => '-'),
            ),
          { concurrency: LOCATE_CONCURRENCY },
        )
        return `git:${stamps.join(',')}`
      })
      const repositoryKey = (repoRoot: string) => Effect.map(repositoryRevisionOf(repoRoot), revision => `${revision}\n${repoRoot}`)
      const threadStatusesOf = (repoRoot: string) => Effect.flatMap(repositoryKey(repoRoot), key => Cache.get(statuses, key))
      const bookmarksOf = (repoRoot: string) => Effect.flatMap(repositoryKey(repoRoot), key => Cache.get(repositoryBookmarks, key))

      const location = (target: string) => Cache.get(locations, target)
      const bestEffortLocation = (target: string) => location(target).pipe(Effect.orElseSucceed(() => Option.none<ThreadLocation>()))

      const locatedWorkspaces = Effect.gen(function* () {
        const workspaces = yield* registry.list
        const present = yield* Effect.filter(workspaces, workspace => fileSystem.exists(workspace.path).pipe(Effect.orElseSucceed(() => false)), {
          concurrency: LOCATE_CONCURRENCY,
        })
        return yield* Effect.forEach(
          present,
          workspace => Effect.map(bestEffortLocation(workspace.path), (found): LocatedWorkspace => ({ workspace, location: found })),
          {
            concurrency: LOCATE_CONCURRENCY,
          },
        )
      })

      const threadView = Effect.fn('repository views thread view')(function* (input: Parameters<RepositoryViews['Service']['threadView']>[0]) {
        const status = input.status
        const sessionIds = [...new Set([...(input.workspace?.sessionIds ?? []), ...(yield* isolated.sessionIdsAt(status.path))])]
        const blankSessionIds = new Set(sessionIds.filter(sessionId => input.activity?.get(sessionId)?.blank === true))
        const caller = input.caller ?? { fromAgent: false, sessionId: undefined }
        const canRebase = ThreadRebaseEligibilityModel.eligibility({
          sessionIds,
          activity: input.activity,
          fromAgent: caller.fromAgent,
          sessionId: caller.sessionId,
        })
        const stale = ThreadIntegrationModel.isStale({
          revisions: status.unlanded,
          behindBookmark: status.behindCount,
          now: yield* Clock.currentTimeMillis,
          afterDays: (yield* settings.get).staleAfterDays,
        })
        const viewerSessionId = input.viewer?.sessionId
        const forkCutAt = input.viewer?.forkCutAt
        const view: ThreadView = {
          name: status.name,
          path: status.path,
          workspaceId: input.workspace?.id ?? null,
          sessionIds,
          finished: ThreadIntegrationModel.isFinishedThread(sessionIds, input.archived, blankSessionIds),
          missing: status.missing,
          behind: status.behind,
          behindCount: status.behindCount,
          unlanded: [...status.unlanded],
        }
        const withStale: ThreadView = stale ? { ...view, stale: true } : view
        const withWorkspaceTitle: ThreadView = input.workspace === undefined ? withStale : { ...withStale, workspaceTitle: input.workspace.title }
        const withEligibility: ThreadView = canRebase === undefined ? withWorkspaceTitle : { ...withWorkspaceTitle, canRebase }
        const visible = IntegrationAttribution.forSession({ records: yield* requests.history(status.path), sessionId: viewerSessionId, forkCutAt })
        const queuedEntry = yield* requests.get(status.path)
        const integrationQueuedAt =
          queuedEntry !== undefined && (viewerSessionId === undefined || queuedEntry.sessionId === undefined || queuedEntry.sessionId === viewerSessionId)
            ? queuedEntry.queuedAt
            : undefined
        const withQueueEvents: ThreadView = { ...withEligibility, integrationQueueEvents: visible.map(event => ({ at: event.at, kind: event.kind })) }
        const withQueue: ThreadView = integrationQueuedAt === undefined ? withQueueEvents : { ...withQueueEvents, integrationQueuedAt }
        if (status.rebasedAt === undefined) return withQueue
        const integrations = IntegrationAttribution.forSession({ records: status.integrations ?? [], sessionId: viewerSessionId, forkCutAt }).map(record =>
          record.tipChangeId === undefined ? { at: record.at } : { at: record.at, tipChangeId: record.tipChangeId },
        )
        const viewWithRebaseTimestamp = { ...withQueue, rebasedAt: status.rebasedAt, integrations }
        if (status.rebasedTipChangeId === undefined) return viewWithRebaseTimestamp
        return { ...viewWithRebaseTimestamp, rebasedTipChangeId: status.rebasedTipChangeId }
      })

      /** Every registered project that is the owning checkout of a jj repository, with its thread workspaces. */
      const scanRepositories = Effect.gen(function* () {
        const workspaces = yield* registry.list
        const byPath = new Map(workspaces.map(workspace => [workspace.path, workspace]))
        const archived = yield* registry.archivedSessionIds
        const currentActivity = yield* activity.display
        const located = yield* locatedWorkspaces
        const repoRoots = [...new Set(located.flatMap(entry => (Option.isSome(entry.location) ? [entry.location.value.repoRoot] : [])))]
        const previous = new Map((yield* SynchronizedRef.get(views)).cached?.value.map(repository => [repository.repoRoot, repository]) ?? [])
        const repositories = yield* Effect.forEach(
          repoRoots,
          repoRoot =>
            Effect.gen(function* () {
              const threadStatuses = yield* threadStatusesOf(repoRoot)
              const bookmarks = yield* bookmarksOf(repoRoot)
              const owner = byPath.get(repoRoot)
              return {
                repoRoot,
                title: owner?.title ?? path.basename(repoRoot),
                workspaceId: owner?.id ?? null,
                bookmark: yield* projectBookmarks.bookmarkFor(repoRoot),
                bookmarks: [...bookmarks.names],
                threads: yield* Effect.forEach(threadStatuses, status =>
                  threadView({ status, workspace: byPath.get(status.path), archived, activity: currentActivity }),
                ),
              } satisfies RepositoryView
            }).pipe(
              // One repository that cannot be read (a main branch that no longer exists, a corrupt index) must not fail
              // every other project's workspace list: it keeps its last good view, or is left out until it reads again.
              Effect.catch(error =>
                Effect.as(
                  Effect.logWarning(
                    `Could not read the thread workspaces of ${repoRoot}: ${error.message} Its last listing is kept; fix the error there, then refresh.`,
                  ),
                  previous.get(repoRoot),
                ),
              ),
            ),
          { concurrency: REPOSITORY_SCAN_CONCURRENCY },
        )
        return repositories.filter((repository): repository is RepositoryView => repository !== undefined)
      }).pipe(Effect.withSpan('repository views scan'))

      const views = yield* SynchronizedRef.make<ViewsState>({ cached: undefined, invalidated: false, failedAt: undefined, generation: 0, scan: undefined })
      const scannedRepositories = yield* SubscriptionRef.make<readonly ScannedRepository[]>([])
      const announceScan = (exit: Exit.Exit<readonly RepositoryView[], ScanError>) =>
        Exit.isSuccess(exit)
          ? SubscriptionRef.set(
              scannedRepositories,
              exit.value.map(repository => ({ repoRoot: repository.repoRoot, paths: repository.threads.map(thread => thread.path) })),
            )
          : Effect.void

      // Check and fork under the ref's lock, so callers that arrive together share one scan.
      const startScan = SynchronizedRef.modifyEffect(views, (current): Effect.Effect<readonly [ScanStart, ViewsState]> => {
        if (current.scan !== undefined) return Effect.succeed([{ started: false, fiber: current.scan }, current])
        const scanGeneration = current.generation
        const settle = (exit: Exit.Exit<readonly RepositoryView[], ScanError>) =>
          Effect.flatMap(Clock.currentTimeMillis, now =>
            SynchronizedRef.update(views, state => {
              const released = { ...state, scan: state.generation === scanGeneration ? undefined : state.scan }
              if (state.generation !== scanGeneration) return released
              if (Exit.isSuccess(exit)) return { ...released, cached: { value: exit.value, at: now }, invalidated: false, failedAt: undefined }
              return { ...released, failedAt: now }
            }),
          ).pipe(Effect.andThen(announceScan(exit)))
        return Effect.map(FiberSet.run(scans, scanRepositories.pipe(Effect.onExit(settle))), (fiber): readonly [ScanStart, ViewsState] => [
          { started: true, fiber },
          { ...current, scan: fiber, failedAt: undefined },
        ])
      })

      const snapshot = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const current = yield* SynchronizedRef.get(views)
        const value = [...(current.cached?.value ?? [])]
        const recentFailure = current.failedAt !== undefined && now - current.failedAt < REPOSITORY_VIEW_TTL_MS
        if (current.scan !== undefined) return { repositories: value, refreshing: true, refreshFailed: false }
        if (!current.invalidated && current.cached !== undefined && now - current.cached.at < REPOSITORY_VIEW_TTL_MS)
          return { repositories: value, refreshing: false, refreshFailed: recentFailure }
        if (recentFailure) return { repositories: value, refreshing: false, refreshFailed: true }
        yield* startScan
        return { repositories: value, refreshing: true, refreshFailed: false }
      })

      const invalidateViews = SynchronizedRef.update(views, state => ({
        ...state,
        generation: state.generation + 1,
        invalidated: true,
        scan: undefined,
        failedAt: undefined,
      }))

      return RepositoryViews.of({
        location,
        bestEffortLocation,
        forgetLocation: target => Cache.invalidate(locations, target),
        locatedWorkspaces,
        snapshot,
        cached: Effect.map(SynchronizedRef.get(views), current => current.cached?.value ?? []),
        // An explicit refresh means "look again": a folder that became a repository since the last miss must be found,
        // so the memoized locations (including cached misses) are dropped with the views.
        startRefresh: Effect.flatMap(Cache.invalidateAll(locations), () => Effect.map(startScan, started => started.started)),
        list: Effect.flatMap(startScan, started => Fiber.join(started.fiber)),
        invalidateViews,
        invalidate: Effect.all([invalidateViews, Cache.invalidateAll(statuses), Cache.invalidateAll(repositoryBookmarks), activity.reset], { discard: true }),
        scanned: SubscriptionRef.changes(scannedRepositories),
        replaceThread: thread =>
          SynchronizedRef.update(views, state =>
            state.cached === undefined
              ? state
              : {
                  ...state,
                  cached: {
                    at: state.cached.at,
                    value: state.cached.value.map(repository =>
                      repository.threads.some(entry => entry.path === thread.path)
                        ? { ...repository, threads: repository.threads.map(entry => (entry.path === thread.path ? thread : entry)) }
                        : repository,
                    ),
                  },
                },
          ),
        threadView,
        findThread: Effect.fn('repository views find thread')(function* (input: Parameters<RepositoryViews['Service']['findThread']>[0]) {
          const threadName = input.location.threadName
          if (threadName === undefined) return undefined
          const workspace = yield* registry.resolveByPath(input.location.workspaceRoot)
          const activitySessionIds =
            workspace === undefined ? [] : [...new Set([...workspace.sessionIds, ...(yield* isolated.sessionIdsAt(input.location.workspaceRoot))])]
          const shouldReadActivity = input.includeActivity !== false && workspace !== undefined && workspace.sessionIds.length > 0
          const viewerSessionId = input.viewerSessionId
          const [status, currentActivity, forkCutAt] = yield* Effect.all(
            [
              threads.status(input.location.repoRoot, threadName),
              shouldReadActivity ? activity.workspaceDisplay(activitySessionIds) : Effect.succeed(undefined),
              viewerSessionId === undefined ? Effect.succeed(undefined) : sessions.forkCutAt(viewerSessionId),
            ],
            { concurrency: 'unbounded' },
          )
          return {
            repoRoot: input.location.repoRoot,
            thread: yield* threadView({
              status,
              workspace,
              archived: yield* registry.archivedSessionIds,
              activity: currentActivity,
              caller: input.caller,
              viewer: viewerSessionId === undefined ? undefined : { sessionId: viewerSessionId, forkCutAt },
            }),
          }
        }),
      })
    }),
  )
}
