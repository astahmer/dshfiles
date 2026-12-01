import type {} from '@deepseek-ai/dsh-subprocess'
import { Git } from '@dshfiles/git-cli'
import { Jj, JjViewReads } from '@dshfiles/jj-cli'
import { Api, DshxPlugin } from '@dshfiles/dshx/effect'
import { DshChildProcessSpawner } from '@dshfiles/dshx/effect/child-process-spawner'
import { HostApis } from '@dshfiles/dshx/effect/host-apis'
import { VcsProviders } from '@dshfiles/vcs-provider-port'
import { NodeFileSystem, NodePath } from '@effect/platform-node'
import { Duration, Effect, Layer, Option } from 'effect'
import { jjIntegrationApi } from './api.js'
import { LandAttention } from './attention-provider.js'
import { AutoIntegration } from './auto-integration.js'
import { Cleanup } from './cleanup.js'
import { DshUpdate } from './dsh-update.js'
import { Executables } from './executables-promise.js'
import { HostEdgesLive, PromptedTurnCountLive } from './host-edges-promise.js'
import { HostHooksLive, rebaseCommand } from './host-hooks-promise.js'
import { IntegrationQueue } from './integration-queue.js'
import { IntegrationRequests } from './integration-requests.js'
import { IsolatedSessions } from './isolated-sessions.js'
import { JjSettingsLive } from './jj-settings.js'
import { WorkspaceProcesses } from './workspace-processes.js'
import { Landing } from './landing.js'
import { MaintenanceLive } from './maintenance.js'
import { ProjectBookmarks } from './project-bookmarks.js'
import { RepoLocks } from './repo-locks.js'
import { RepositoryViews } from './repository-views.js'
import { RepositoryWatch } from './repository-watch.js'
import { SessionActivity } from './session-activity.js'
import { jjIntegrationSettings } from './settings.js'
import { ThreadIntegrationModel } from './thread-integration-state.js'
import { ThreadLifecycle } from './thread-lifecycle.js'
import { ThreadWorkspaces } from './thread-workspaces.js'
import { WorkspaceSync } from './workspace-sync.js'
import { WorkspaceSetupService } from './workspace-setup.js'

const JJ_TIMEOUT = Duration.minutes(2)
const JJ_PROVIDER_PRIORITY = 100
const GIT_PROVIDER_PRIORITY = 50
const MAX_JJ_STDOUT_BYTES = 512 * 1024
const MAX_JJ_STDERR_BYTES = 64 * 1024

const PlatformLive = Layer.mergeAll(DshChildProcessSpawner.layer, NodeFileSystem.layer, NodePath.layer)

const BaseLive = Layer.mergeAll(
  PromptedTurnCountLive,
  RepoLocks.layer,
  Executables.layer,
  JjSettingsLive,
  HostEdgesLive,
  IntegrationRequests.layer,
  IsolatedSessions.layer,
  HostApis.layer,
  WorkspaceProcesses.layer,
)

const JjIntegrationLive = Layer.mergeAll(MaintenanceLive, HostHooksLive, IntegrationQueue.layer, RepositoryWatch).pipe(
  Layer.provideMerge(
    Layer.mergeAll(AutoIntegration.layer, Cleanup.layer, ThreadLifecycle.layer, LandAttention.layer, WorkspaceSetupService.layer, DshUpdate.layer),
  ),
  Layer.provideMerge(Landing.layer),
  Layer.provideMerge(Layer.mergeAll(RepositoryViews.layer, WorkspaceSync.layer)),
  Layer.provideMerge(SessionActivity.layer),
  Layer.provideMerge(ThreadWorkspaces.layer),
  Layer.provideMerge(ProjectBookmarks.layer),
  Layer.provideMerge(JjViewReads.layer),
  Layer.provideMerge(Jj.layerWith({ timeout: JJ_TIMEOUT, maxStdoutBytes: MAX_JJ_STDOUT_BYTES, maxStderrBytes: MAX_JJ_STDERR_BYTES })),
  // Automatic fetch runs git in a git-only repository; thread workspaces get their own Git through ThreadWorkspaces.layer.
  Layer.provideMerge(Git.layer),
  Layer.provideMerge(BaseLive),
  Layer.provideMerge(PlatformLive),
)

const handlers = Api.handlers(jjIntegrationApi, {
  ownWorkspaceFor: input => ThreadLifecycle.use(lifecycle => lifecycle.ownWorkspaceFor(input)),
  provision: input => ThreadLifecycle.use(lifecycle => lifecycle.provision(input)),
  isolate: (input, call) => ThreadLifecycle.use(lifecycle => lifecycle.isolate(input, call.caller)),
  sessionWorkspace: input => IsolatedSessions.use(isolated => Effect.map(isolated.get(input.sessionId), found => ({ path: found?.path ?? null }))),
  destination: input => ThreadLifecycle.use(lifecycle => lifecycle.destination(input)),
  classifyWorkspaces: input => ThreadLifecycle.use(lifecycle => lifecycle.classifyWorkspaces(input)),
  projects: () => ThreadLifecycle.use(lifecycle => lifecycle.projects),
  noFolder: () => ThreadLifecycle.use(lifecycle => lifecycle.noFolder),
  repositories: input =>
    RepositoryViews.use(views => views.snapshot).pipe(
      Effect.map(snapshot => {
        const limit = input.revisionLimit
        if (limit === undefined) return snapshot
        return {
          refreshing: snapshot.refreshing,
          refreshFailed: snapshot.refreshFailed,
          repositories: snapshot.repositories.map(repository => ({
            ...repository,
            threads: repository.threads.map(thread => ThreadIntegrationModel.withRevisionLimit(thread, limit)),
          })),
        }
      }),
    ),
  refreshRepositories: () => RepositoryViews.use(views => Effect.map(views.startRefresh, started => ({ started }))),
  threadAt: input => ThreadLifecycle.use(lifecycle => lifecycle.threadAt(input)),
  revisionGraph: input => ThreadWorkspaces.use(threads => Effect.map(threads.revisionGraph(input.path), graph => ({ graph }))),
  // A land from a client view resolves its ready-to-land inbox item before it answers (round three item 28), and the
  // provider's next pass confirms it instead of waiting for its safety tick.
  land: input =>
    Landing.use(landing => landing.land({ path: input.path, sessionId: input.sessionId, fromAgent: false, bookmark: input.bookmark })).pipe(
      Effect.tap(result => (result.status === 'landed' ? LandAttention.use(attention => attention.landed(input.path)) : Effect.void)),
      Effect.ensuring(LandAttention.use(attention => attention.refresh)),
    ),
  queueLand: input => Landing.use(landing => landing.queue({ path: input.path, sessionId: input.sessionId })),
  cancelQueuedLand: input => Landing.use(landing => landing.cancel(input.path)),
  integrationProgress: input => IntegrationRequests.use(requests => Effect.map(requests.progress(input.path), progress => ({ progress }))),
  reviewHistory: input => ThreadLifecycle.use(lifecycle => lifecycle.reviewHistory(input)),
  threadStatus: (input, call) => ThreadLifecycle.use(lifecycle => lifecycle.threadStatus(input, call.caller)),
  projectBookmark: input => ThreadLifecycle.use(lifecycle => lifecycle.projectBookmark(input)),
  setProjectBookmark: input => ThreadLifecycle.use(lifecycle => lifecycle.setProjectBookmark(input)),
  bookmarkConflict: input => ThreadLifecycle.use(lifecycle => lifecycle.bookmarkConflict(input)),
  resolveBookmarkConflict: input => ThreadLifecycle.use(lifecycle => lifecycle.resolveBookmarkConflict(input)),
  landThread: (input, call) => ThreadLifecycle.use(lifecycle => lifecycle.landThread(input, call.caller)),
  workspaceSync: () => WorkspaceSync.use(sync => Effect.map(sync.current, current => ({ sync: current }))),
  updateCheck: input => DshUpdate.use(update => update.check({ fetch: input.fetch ?? true })),
  updateApply: () => DshUpdate.use(update => update.apply),
  landImpact: input => DshUpdate.use(update => update.landImpact(input.path)),
  workspaceSetup: input => WorkspaceSetupService.use(setup => setup.ensure(input)),
  cancelWorkspaceSetup: input => WorkspaceSetupService.use(setup => setup.cancel(input)),
  discard: input => ThreadLifecycle.use(lifecycle => lifecycle.discard(input)),
  discardMany: input => ThreadLifecycle.use(lifecycle => lifecycle.discardMany(input)),
  cleanupWorkspaces: input =>
    Cleanup.use(cleanup => (input.apply ? Effect.flatMap(cleanup.startManual(input), started => started.done) : cleanup.preview(input))),
  // The job owns the removal once queued; its failure is reported on the trail, not to a request that already returned.
  startCleanup: input => Cleanup.use(cleanup => Effect.map(cleanup.startManual(input), started => ({ job: started.job }))),
  cleanupJobs: input => Cleanup.use(cleanup => Effect.map(cleanup.jobs(input.path), scoped => ({ repoRoot: scoped.repoRoot, jobs: [...scoped.jobs] }))),
})

/** jj-integration as a `@dshfiles/vcs-provider-port` provider: the port's callers isolate and snapshot without naming jj. */
const vcsProviderHandlers = Api.handlers(VcsProviders.contract('@dshfiles/jj-integration'), {
  detect: input =>
    RepositoryViews.use(views =>
      Effect.map(views.bestEffortLocation(input.path), location =>
        Option.match(location, {
          onNone: () => ({ match: null }),
          onSome: found => ({
            // jj keeps its priority; a git-only repository still beats @dshfiles/git-worktrees (10) because these threads can land.
            match: {
              vcs: found.vcs ?? 'jj',
              priority: found.vcs === 'git' ? GIT_PROVIDER_PRIORITY : JJ_PROVIDER_PRIORITY,
              repoRoot: found.repoRoot,
              workspaceRoot: found.workspaceRoot,
              isolated: found.threadName !== undefined,
            },
          }),
        }),
      ),
    ),
  threadsDirectories: input =>
    ThreadWorkspaces.use(threads =>
      Effect.map(
        Effect.forEach(input.repoRoots, repoRoot => Effect.map(threads.threadsDirectory(repoRoot), threadsDirectory => ({ repoRoot, threadsDirectory }))),
        directories => ({ directories }),
      ),
    ),
  provision: input =>
    ThreadLifecycle.use(lifecycle =>
      Effect.map(lifecycle.provision(input), provisioned => ({ workspaceId: provisioned.workspaceId, isolated: provisioned.isolated })),
    ),
  snapshot: input =>
    ThreadWorkspaces.use(threads =>
      Effect.gen(function* () {
        const snapshot = yield* threads.snapshotFiles(input.path)
        // The revision is a label for the snapshot: failing to name it never fails the snapshot.
        const revision = yield* threads.snapshotRevision(input.path, snapshot).pipe(Effect.orElseSucceed(() => null))
        return revision === null ? { snapshot } : { snapshot, revision }
      }),
    ),
  restore: input => ThreadWorkspaces.use(threads => Effect.map(threads.restoreFiles(input.path, input.snapshot), previous => ({ previous }))),
})

export default {
  ...DshxPlugin.make({
    name: 'jj-integration',
    inject: ['subprocess', 'sessionController', 'sessionProjections'],
    settings: [jjIntegrationSettings],
    layer: JjIntegrationLive,
    apis: [Api.bind(jjIntegrationApi, handlers), Api.bind(VcsProviders.contract('@dshfiles/jj-integration'), vcsProviderHandlers)],
  }),
  commands: [rebaseCommand],
}
