import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkspaceId, type Workspace } from '@deepseek-ai/dsh-workspace'
import { NodeServices } from '@effect/platform-node'
import { describe, expect, it } from '@effect/vitest'
import { Deferred, Duration, Effect, Layer, References, Ref } from 'effect'
import { TestClock } from 'effect/testing'
import { GitFailed, NotARepository } from './errors.js'
import { SessionReads, WorkspaceRegistry } from './host-edges-promise.js'
import { IntegrationRequests } from './integration-requests.js'
import { IsolatedSessions } from './isolated-sessions.js'
import { jjSettingsTest } from './jj-settings.js'
import { ProjectBookmarks } from './project-bookmarks.js'
import { RepositoryViews } from './repository-views.js'
import { SessionActivity } from './session-activity.js'
import { ThreadWorkspaces, type ThreadStatus } from './thread-workspaces.js'

const fixture = Effect.gen(function* () {
  const scans = yield* Ref.make(0)
  const release = yield* Deferred.make<void>()
  const registry = Layer.mock(WorkspaceRegistry, {
    list: Effect.succeed([]),
    archivedSessionIds: Effect.succeed(new Set<string>()),
  })
  const layer = RepositoryViews.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        registry,
        Layer.mock(ThreadWorkspaces, {}),
        Layer.mock(ProjectBookmarks, {}),
        Layer.mock(SessionReads, {}),
        Layer.mock(SessionActivity, { display: Ref.update(scans, count => count + 1).pipe(Effect.andThen(Deferred.await(release)), Effect.as(undefined)) }),
        Layer.mock(IntegrationRequests, {}),
        Layer.mock(IsolatedSessions, {}),
        jjSettingsTest(),
        NodeServices.layer,
      ),
    ),
  )
  return { scans, release, layer }
})

describe('RepositoryViews scan start', () => {
  it.live('starts one scan when two callers ask at once, even when the scheduler yields between them', () =>
    Effect.gen(function* () {
      const { scans, release, layer } = yield* fixture
      yield* Effect.gen(function* () {
        const views = yield* RepositoryViews
        const started = yield* Effect.all([views.startRefresh, views.startRefresh, views.startRefresh], { concurrency: 'unbounded' }).pipe(
          Effect.provideService(References.MaxOpsBeforeYield, 4),
        )
        yield* Effect.yieldNow
        yield* Deferred.succeed(release, undefined)
        expect(started.filter(Boolean)).toHaveLength(1)
        expect(yield* Ref.get(scans)).toBe(1)
        expect(yield* views.list).toEqual([])
      }).pipe(Effect.provide(layer), Effect.timeout('5 seconds'))
    }),
  )
})

describe('RepositoryViews thread statuses', () => {
  it.live('lists a repository again when its operation head moves, and only then', () =>
    Effect.gen(function* () {
      const repoRoot = yield* Effect.promise(() => mkdtemp(join(tmpdir(), 'jj-views-op-heads-')))
      const heads = join(repoRoot, '.jj', 'repo', 'op_heads', 'heads')
      yield* Effect.promise(() => mkdir(join(heads, 'aaaa'), { recursive: true }))
      const lists = yield* Ref.make(0)
      const workspace: Workspace = {
        id: WorkspaceId('workspace-1'),
        path: repoRoot,
        title: 'repo',
        createdAt: '2026-11-09T00:00:00.000Z',
        updatedAt: '2026-11-09T00:00:00.000Z',
        sessionIds: [],
        setTitle: () => Promise.resolve(),
        attachSession: () => Promise.resolve(),
        insertSessionBefore: () => Promise.resolve(),
        detachSession: () => Promise.resolve(),
        status: () => Promise.resolve('ok'),
      }
      const layer = RepositoryViews.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(WorkspaceRegistry, { list: Effect.succeed([workspace]), archivedSessionIds: Effect.succeed(new Set<string>()) }),
            Layer.mock(ThreadWorkspaces, {
              locate: () => Effect.succeed({ repoRoot, workspaceRoot: repoRoot, threadName: undefined }),
              list: () =>
                Effect.as(
                  Ref.update(lists, count => count + 1),
                  [],
                ),
              bookmarks: () => Effect.succeed({ current: null, names: [] }),
            }),
            Layer.mock(ProjectBookmarks, { bookmarkFor: () => Effect.succeed('main') }),
            Layer.mock(SessionReads, {}),
            Layer.mock(SessionActivity, { display: Effect.succeed(undefined) }),
            Layer.mock(IntegrationRequests, {}),
            Layer.mock(IsolatedSessions, {}),
            jjSettingsTest(),
            NodeServices.layer,
          ),
        ),
      )
      yield* Effect.gen(function* () {
        const views = yield* RepositoryViews
        yield* views.list
        yield* views.list
        expect(yield* Ref.get(lists)).toBe(1)
        yield* Effect.promise(() => rename(join(heads, 'aaaa'), join(heads, 'bbbb')))
        yield* views.list
        expect(yield* Ref.get(lists)).toBe(2)
      }).pipe(Effect.provide(layer), Effect.ensuring(Effect.promise(() => rm(repoRoot, { recursive: true, force: true }))))
    }),
  )
})

const workspaceAt = (folder: string, index = 1): Workspace => ({
  id: WorkspaceId(`workspace-${String(index)}`),
  path: folder,
  title: `repo ${String(index)}`,
  createdAt: '2026-12-05T00:00:00.000Z',
  updatedAt: '2026-12-05T00:00:00.000Z',
  sessionIds: [],
  setTitle: () => Promise.resolve(),
  attachSession: () => Promise.resolve(),
  insertSessionBefore: () => Promise.resolve(),
  detachSession: () => Promise.resolve(),
  status: () => Promise.resolve('ok'),
})

const viewsOver = (workspaces: readonly Workspace[], threads: Partial<ThreadWorkspaces['Service']>) =>
  RepositoryViews.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(WorkspaceRegistry, { list: Effect.succeed([...workspaces]), archivedSessionIds: Effect.succeed(new Set<string>()) }),
        Layer.mock(ThreadWorkspaces, threads),
        Layer.mock(ProjectBookmarks, { bookmarkFor: () => Effect.succeed('main') }),
        Layer.mock(SessionReads, {}),
        Layer.mock(SessionActivity, { display: Effect.succeed(undefined) }),
        Layer.mock(IntegrationRequests, {}),
        Layer.mock(IsolatedSessions, {}),
        jjSettingsTest(),
        NodeServices.layer,
      ),
    ),
  )

describe('RepositoryViews git repositories', () => {
  it.effect('reads a git repository again when a ref moves, not each time its thread statuses age past 30 seconds', () =>
    Effect.gen(function* () {
      const repoRoot = yield* Effect.promise(() => mkdtemp(join(tmpdir(), 'jj-views-git-')))
      const heads = join(repoRoot, '.git', 'refs', 'heads')
      yield* Effect.promise(() => mkdir(heads, { recursive: true }))
      const lists = yield* Ref.make(0)
      const bookmarkReads = yield* Ref.make(0)
      const layer = viewsOver([workspaceAt(repoRoot)], {
        locate: () => Effect.succeed({ repoRoot, workspaceRoot: repoRoot, threadName: undefined, vcs: 'git' }),
        list: () => Effect.as(Ref.update(lists, count => count + 1), []),
        bookmarks: () => Effect.as(Ref.update(bookmarkReads, count => count + 1), { current: null, names: [] }),
      })
      yield* Effect.gen(function* () {
        const views = yield* RepositoryViews
        yield* views.list
        yield* TestClock.adjust(Duration.seconds(31))
        yield* views.list
        expect([yield* Ref.get(lists), yield* Ref.get(bookmarkReads)]).toEqual([1, 1])
        // git writes a ref to a lock file and renames it into place, which moves the directory's mtime.
        yield* Effect.promise(() => new Promise(resolve => setTimeout(resolve, 20)))
        yield* Effect.promise(() => writeFile(join(heads, 'feature'), `${'a'.repeat(40)}\n`))
        yield* views.list
        expect([yield* Ref.get(lists), yield* Ref.get(bookmarkReads)]).toEqual([2, 2])
      }).pipe(Effect.provide(layer), Effect.ensuring(Effect.promise(() => rm(repoRoot, { recursive: true, force: true }))))
    }),
  )

  it.live('lists every readable repository when another one fails, instead of failing the whole scan', () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), 'jj-views-partial-')))
      const healthy = join(root, 'healthy')
      const broken = join(root, 'broken')
      yield* Effect.promise(() => Promise.all([mkdir(join(healthy, '.git'), { recursive: true }), mkdir(join(broken, '.git'), { recursive: true })]))
      const layer = viewsOver([workspaceAt(healthy, 1), workspaceAt(broken, 2)], {
        locate: target => Effect.succeed({ repoRoot: target, workspaceRoot: target, threadName: undefined, vcs: 'git' }),
        list: target =>
          target === broken ? Effect.fail(new GitFailed({ detail: 'No branch "main" exists here or on origin.' })) : Effect.succeed([]),
        bookmarks: () => Effect.succeed({ current: null, names: [] }),
      })
      yield* Effect.gen(function* () {
        const views = yield* RepositoryViews
        expect((yield* views.list).map(repository => repository.repoRoot)).toEqual([healthy])
      }).pipe(Effect.provide(layer), Effect.ensuring(Effect.promise(() => rm(root, { recursive: true, force: true }))))
    }),
  )
})

describe('RepositoryViews stale classification', () => {
  it.live('marks pending work the bookmark moved past as stale, and leaves recently authored work ready', () =>
    Effect.gen(function* () {
      const repoRoot = yield* Effect.promise(() => mkdtemp(join(tmpdir(), 'jj-views-stale-')))
      yield* Effect.promise(() => mkdir(join(repoRoot, '.jj', 'repo', 'op_heads', 'heads', 'aaaa'), { recursive: true }))
      const now = Date.now()
      const threadAt = (name: string, at: number): ThreadStatus => ({
        name,
        path: join(repoRoot, name),
        repoRoot,
        missing: false,
        unlanded: [{ changeId: `${name}-change`, commitId: 'a'.repeat(40), description: 'feat: pending work', conflict: false, at }],
        behind: true,
        behindCount: 3,
      })
      const workspace: Workspace = {
        id: WorkspaceId('workspace-1'),
        path: repoRoot,
        title: 'repo',
        createdAt: '2026-11-09T00:00:00.000Z',
        updatedAt: '2026-11-09T00:00:00.000Z',
        sessionIds: [],
        setTitle: () => Promise.resolve(),
        attachSession: () => Promise.resolve(),
        insertSessionBefore: () => Promise.resolve(),
        detachSession: () => Promise.resolve(),
        status: () => Promise.resolve('ok'),
      }
      const layer = RepositoryViews.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(WorkspaceRegistry, { list: Effect.succeed([workspace]), archivedSessionIds: Effect.succeed(new Set<string>()) }),
            Layer.mock(ThreadWorkspaces, {
              locate: () => Effect.succeed({ repoRoot, workspaceRoot: repoRoot, threadName: undefined }),
              list: () => Effect.succeed([threadAt('thread-stale', now - 30 * 86_400_000), threadAt('thread-fresh', now - 60 * 60_000)]),
              bookmarks: () => Effect.succeed({ current: null, names: [] }),
            }),
            Layer.mock(ProjectBookmarks, { bookmarkFor: () => Effect.succeed('main') }),
            Layer.mock(SessionReads, {}),
            Layer.mock(SessionActivity, { display: Effect.succeed(undefined) }),
            Layer.mock(IntegrationRequests, { history: () => Effect.succeed([]), get: () => Effect.succeed(undefined) }),
            IsolatedSessions.memory,
            jjSettingsTest(),
            NodeServices.layer,
          ),
        ),
      )
      yield* Effect.gen(function* () {
        const views = yield* RepositoryViews
        const [repository] = yield* views.list
        expect(repository?.threads.map(thread => [thread.name, thread.stale])).toEqual([
          ['thread-stale', true],
          ['thread-fresh', undefined],
        ])
      }).pipe(Effect.provide(layer), Effect.ensuring(Effect.promise(() => rm(repoRoot, { recursive: true, force: true }))))
    }),
  )
})

describe('RepositoryViews folder locations', () => {
  it.effect('spreads the re-locates of folders cached by one scan instead of re-locating them all in one later scan', () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), 'jj-views-locations-')))
      const paths = Array.from({ length: 80 }, (_, index) => join(root, `project-${String(index)}`))
      yield* Effect.promise(() => Promise.all(paths.map(folder => mkdir(folder))))
      const locates = yield* Ref.make(0)
      const workspaces = paths.map((folder, index): Workspace => ({
        id: WorkspaceId(`workspace-${String(index)}`),
        path: folder,
        title: `project ${String(index)}`,
        createdAt: '2026-11-12T00:00:00.000Z',
        updatedAt: '2026-11-12T00:00:00.000Z',
        sessionIds: [],
        setTitle: () => Promise.resolve(),
        attachSession: () => Promise.resolve(),
        insertSessionBefore: () => Promise.resolve(),
        detachSession: () => Promise.resolve(),
        status: () => Promise.resolve('ok'),
      }))
      const layer = RepositoryViews.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(WorkspaceRegistry, { list: Effect.succeed(workspaces), archivedSessionIds: Effect.succeed(new Set<string>()) }),
            Layer.mock(ThreadWorkspaces, {
              locate: () => Ref.update(locates, count => count + 1).pipe(Effect.andThen(Effect.fail(new NotARepository({ detail: 'not jj' })))),
            }),
            Layer.mock(ProjectBookmarks, {}),
            Layer.mock(SessionReads, {}),
            Layer.mock(SessionActivity, { display: Effect.succeed(undefined) }),
            Layer.mock(IntegrationRequests, {}),
            Layer.mock(IsolatedSessions, {}),
            jjSettingsTest(),
            NodeServices.layer,
          ),
        ),
      )
      yield* Effect.gen(function* () {
        const views = yield* RepositoryViews
        yield* views.list
        expect(yield* Ref.get(locates)).toBe(80)
        yield* TestClock.adjust(Duration.minutes(31))
        yield* views.list
        expect((yield* Ref.get(locates)) - 80).toBeLessThan(20)
        yield* TestClock.adjust(Duration.minutes(15))
        yield* views.list
        expect(yield* Ref.get(locates)).toBe(160)
      }).pipe(Effect.provide(layer), Effect.ensuring(Effect.promise(() => rm(root, { recursive: true, force: true }))))
    }),
  )
})
