import type {} from '@deepseek-ai/dsh-schedule'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-subprocess'
import type {} from '@deepseek-ai/dsh-user-questions'
import { Api, DshxPlugin, HostContext, HostEvents } from '@dshfiles/dshx/effect'
import { DshChildProcessSpawner } from '@dshfiles/dshx/effect/child-process-spawner'
import { HostApis } from '@dshfiles/dshx/effect/host-apis'
import { Settings } from '@dshfiles/dshx/effect/settings'
import { StorageDomain } from '@dshfiles/dshx/effect/storage-domain'
import { NodeFileSystem, NodePath } from '@effect/platform-node'
import { Effect, Layer, Option } from 'effect'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { AutoRestart, DEFAULT_POSTPONE_MINUTES, supervisedLaunchCommand } from './auto-restart.js'
import { autoRestartEvents } from './auto-restart-events.js'
import { threadSidebarAttentionApi } from './attention-api.js'
import { ThreadAttention } from './attention-store.js'
import { threadSidebarAutoSettleApi } from './auto-settle-api.js'
import { AutoSettle, AutoSettleSources } from './auto-settle-host.js'
import { ReminderWake, ReminderWakeSources } from './reminder-wake-host.js'
import { ClientModules } from './client-modules-promise.js'
import { FailedTurns } from './failed-turns.js'
import { FinishedTurnAttention } from './inbox-provider.js'
import { InflightTurns } from './inflight-turns.js'
import { LiveTurns } from './live-turns.js'
import { PendingApprovals } from './pending-approvals.js'
import { threadSidebarLiveTurnsApi } from './live-turns-api.js'
import { threadSidebarMachineApi } from './machine-api.js'
import { threadMentionCandidateApi } from './mention-candidate-api.js'
import { resolveThreadMentionCandidate } from './mention-candidate.js'
import { threadSidebarThreadDirectoriesApi } from './thread-directories-api.js'
import { MachineName } from './machine-name.js'
import { threadSidebarNavigationApi } from './navigation-api.js'
import { notificationHistoryApi } from './notification-history-api.js'
import { NotificationHistory } from './notification-history.js'
import { notificationHistoryRecorder } from './notification-history-host.js'
import { NavigationCounter } from './navigation-counter.js'
import { OutsideReload } from './outside-reload-promise.js'
import { ProfileChange, bootProfileName } from './profile-change.js'
import { threadSidebarPendingQuestionsApi } from './pending-questions-api.js'
import { threadSidebarPluginUpdatesApi } from './plugin-updates-api.js'
import { PluginUpdateWatch } from './plugin-updates.js'
import { threadQueueApi } from './queue-api.js'
import { threadQueueHandlers } from './queue-host.js'
import { OpenToolCalls } from './open-tool-calls.js'
import { AutoResumeReport, Recoveries, bootRecovery } from './recoveries.js'
import { threadSidebarRecoveryApi } from './recovery-api.js'
import { threadSidebarRestartApi } from './restart-api.js'
import { RecoveryStore } from './restart-recovery.js'
import { RestartControl, RestartDrain } from './restart.js'
import { StateFiles } from './runtime-files.js'
import { SessionEvents, attentionRecorder, inflightTracker } from './session-events.js'
import { SessionLineage } from './session-lineage.js'
import { threadSidebarSessionArchiveApi } from './session-archive-api.js'
import { threadSidebarSettings } from './settings.js'
import { SettledGateModel, type SettledSessionHeader } from './settled-gate.js'
import { threadSidebarSettledApi } from './settled-api.js'
import { SettledStore } from './settled-store.js'
import { SettledThreadsModel } from './settled-threads.js'
import { ThreadSubscriptionActions } from './subscription-actions.js'
import { subscriptionChangeEvents, subscriptionNoticeHostLayer, subscriptionNoticer } from './subscription-notices-host.js'
import { threadSubscriptionsApi } from './subscriptions-api.js'
import { ThreadSubscriptions } from './subscriptions-store.js'
import { SidebarHost, modelRouteProjection } from './sidebar-host-promise.js'
import { SidebarSettings } from './sidebar-settings.js'
import { threadActionsApi } from './thread-actions-api.js'
import { ThreadActions, threadCommandsLayer } from './thread-host-promise.js'
import { threadViewsApi } from './thread-views-api.js'
import { ThreadViews } from './thread-views-host.js'
import { threadSidebarTreeApi } from './sidebar-tree-api.js'
import { SidebarTrees } from './sidebar-tree-host.js'
import { userNotificationApi } from './user-notification-api.js'
import { UserNotifications } from './user-notification-host.js'

/**
 * A settled Session runs no model step until it is unsettled: a late wake (subagent settlement, queued follow-up,
 * reminder) proposes a step this rejects, which the loop ends as `blocked` without a request. The gate answers
 * synchronously from the settled ids of the last committed settings revision, before the rest of the chain runs.
 *
 * A reminder is the exception: it always reaches its thread, so the settled status it finds is lifted and the step
 * it proposes runs. The claim already carried the message into this step, so refusing it would drop the reminder.
 */
const settledGate = Layer.effectDiscard(
  Effect.gen(function* () {
    const { ctx } = yield* HostContext
    const settings = yield* SidebarSettings
    const ownersOf = (header: SettledSessionHeader) =>
      SettledGateModel.lineage({
        header,
        settledSessionIds: settings.settledSessionIdsNow(),
        // Live agents carry the durable headers of a chain the walk can still read; a settled parent
        // that is not live answers from the child's own recorded parentSession instead.
        parentHeader: sessionId => ctx.agents.list().find(candidate => String(candidate.id) === sessionId)?.session.header,
      })
    yield* HostEvents.interceptAsync('agent/pre-step', ({ args: [payload], next }) => {
      const owners = ownersOf(payload.agent.session.header)
      if (SettledGateModel.stepFor({ settledOwners: owners, messages: payload.messages }) === 'run') {
        if (owners.length === 0) return next
        return settings.unsettle(owners).pipe(
          Effect.andThen(next),
          // A refused write keeps the old rule: no step without a settled status that no longer holds.
          Effect.catch(() => Effect.succeed({ kind: 'reject' as const })),
        )
      }
      return Effect.succeed({ kind: 'reject' as const })
    })
  }),
)

const platform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)

const hostEdge = Layer.mergeAll(
  SidebarHost.layer,
  StorageDomain.layer,
  OutsideReload.layer,
  SessionEvents.layer,
  DshChildProcessSpawner.layer,
  SidebarSettings.layer.pipe(Layer.provideMerge(Settings.layer(threadSidebarSettings))),
).pipe(Layer.provideMerge(platform))

// FailedTurns lives here, below every service, so auto-settle and the inbox read the one persistent store.
const runtimeState = Layer.mergeAll(
  InflightTurns.layer,
  Recoveries.layer,
  NavigationCounter.layer,
  OpenToolCalls.layer,
  ThreadSubscriptions.layer,
  FailedTurns.layer,
).pipe(Layer.provideMerge(RecoveryStore.layer), Layer.provideMerge(StateFiles.layer))

const restart = RestartDrain.layer.pipe(Layer.provideMerge(RestartControl.layerWith({ env: process.env, homeDirectory: homedir() })))

const bootProfileDirectory = join(resolve(process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')), 'profiles', bootProfileName(process.argv))

/** The automatic restart, fed by the Host files that changed since boot and the booted profile's reconciled manifest. */
const autoRestart = Layer.unwrap(
  Effect.gen(function* () {
    const settings = yield* SidebarSettings
    const modules = yield* ClientModules
    const profile = yield* ProfileChange
    return AutoRestart.layerWith({
      policy: settings.autoRestart,
      updates: Effect.gen(function* () {
        const plugins = yield* modules.pendingPlugins
        return (yield* profile.changed) ? [...plugins, 'profile'] : plugins
      }),
      command: supervisedLaunchCommand(process.env.DSHFILES_DIR),
    })
  }),
).pipe(Layer.provide(ProfileChange.layerWith({ profileDirectory: bootProfileDirectory })))

const autoSettle = AutoSettle.schedule().pipe(Layer.provideMerge(AutoSettle.layer), Layer.provideMerge(AutoSettleSources.layer))

const reminderWake = ReminderWake.schedule().pipe(Layer.provideMerge(ReminderWake.layer), Layer.provideMerge(ReminderWakeSources.layer))

const threads = threadCommandsLayer.pipe(Layer.provideMerge(Layer.mergeAll(ThreadActions.layer, ThreadViews.layer, SidebarTrees.layer)))

const restartWithUpdates = autoRestart.pipe(
  Layer.provideMerge(restart),
  Layer.provideMerge(ClientModules.layer.pipe(Layer.provideMerge(PluginUpdateWatch.layer))),
)

const services = Layer.mergeAll(
  ThreadAttention.layer,
  NotificationHistory.layer,
  subscriptionNoticeHostLayer,
  ThreadSubscriptionActions.layer,
  restartWithUpdates,
  autoSettle,
  reminderWake,
  threads,
  MachineName.layer,
  LiveTurns.layer,
  PendingApprovals.layer,
  UserNotifications.layer,
).pipe(Layer.provideMerge(runtimeState))

const workers = Layer.mergeAll(
  attentionRecorder,
  notificationHistoryRecorder,
  inflightTracker,
  bootRecovery.pipe(Layer.provide(AutoResumeReport.layer)),
  settledGate,
  modelRouteProjection,
  subscriptionNoticer,
  subscriptionChangeEvents,
  autoRestartEvents,
  FinishedTurnAttention.layer.pipe(Layer.provide(Layer.mergeAll(HostApis.layer, SessionLineage.layer))),
)

const threadSidebarLayer = workers.pipe(Layer.provideMerge(services), Layer.provideMerge(hostEdge))

export default DshxPlugin.make({
  name: '@dshfiles/thread-sidebar',
  settings: [threadSidebarSettings],
  inject: [
    'agents',
    'commands',
    'connection',
    'sessionController',
    'sessionPersistence',
    'sessionProjections',
    'sessionQuery',
    'sessions',
    'storageDomain',
    'subprocess',
    'workspaceController',
    'workspaceRegistry',
  ],
  layer: threadSidebarLayer,
  apis: [
    Api.bind(notificationHistoryApi, {
      list: () => NotificationHistory.use(history => history.snapshot),
      setRead: input => NotificationHistory.use(history => history.setRead(input)),
      setDismissed: input => NotificationHistory.use(history => history.setDismissed(input)),
      clear: input => NotificationHistory.use(history => history.clear(input)),
    }),
    Api.bind(threadSidebarRestartApi, {
      availability: () =>
        Effect.gen(function* () {
          const control = yield* RestartControl
          return { available: control.available, run: control.run, pending: yield* RestartDrain.use(drain => drain.pending) }
        }),
      requestRestart: () => RestartControl.use(control => control.request),
      requestRestartWhenIdle: () => RestartDrain.use(drain => drain.request),
      cancelPendingRestart: () => RestartDrain.use(drain => drain.cancel),
      autoRestartStatus: () => AutoRestart.use(auto => auto.status),
      postponeAutoRestart: input => AutoRestart.use(auto => auto.postpone(input.minutes ?? DEFAULT_POSTPONE_MINUTES)),
      resumeAutoRestart: () => AutoRestart.use(auto => auto.resume),
      launchUrl: () => RestartControl.use(control => Effect.map(control.launchUrl, url => ({ url }))),
    }),
    Api.bind(threadSidebarRecoveryApi, {
      pending: () =>
        Recoveries.use(recoveries =>
          Effect.gen(function* () {
            const entries = yield* recoveries.pending
            const autoResume = yield* recoveries.lastAutoResume
            const base = {
              sessionIds: entries.map(entry => entry.sessionId),
              entries: entries.map(entry => {
                const row = { sessionId: entry.sessionId, reason: entry.reason, interruptedAt: entry.interruptedAt }
                return entry.openTools === undefined ? row : { ...row, openTools: [...entry.openTools] }
              }),
            }
            return Option.match(autoResume, {
              onNone: () => base,
              onSome: outcome => ({
                ...base,
                autoResume: {
                  at: outcome.at,
                  resumed: outcome.resumed.map(entry => ({ sessionId: entry.sessionId, openTools: [...entry.openTools] })),
                  skipped: outcome.skipped.map(entry => ({ sessionId: entry.sessionId, reason: entry.reason })),
                },
              }),
            })
          }),
        ),
      resume: input => Recoveries.use(recoveries => Effect.map(recoveries.resume(input.sessionId), accepted => ({ accepted }))),
      dismiss: input => Recoveries.use(recoveries => Effect.map(recoveries.dismiss(input.sessionId), dismissed => ({ dismissed }))),
    }),
    Api.bind(threadSidebarNavigationApi, {
      record: input => NavigationCounter.use(counter => Effect.as(counter.record(input), { recorded: true })),
      counts: () => NavigationCounter.use(counter => counter.counts),
      reset: () => NavigationCounter.use(counter => counter.reset),
    }),
    Api.bind(threadSidebarThreadDirectoriesApi, {
      list: input => ThreadActions.use(actions => actions.threadDirectories(input)),
    }),
    Api.bind(threadSidebarMachineApi, {
      name: () => MachineName.use(machine => Effect.map(machine.name, name => ({ name }))),
    }),
    Api.bind(threadMentionCandidateApi, {
      resolve: input => resolveThreadMentionCandidate(input),
    }),
    Api.bind(threadSidebarLiveTurnsApi, {
      list: () => LiveTurns.use(live => live.list),
    }),
    Api.bind(threadSidebarPluginUpdatesApi, {
      pending: () => ClientModules.use(modules => Effect.map(modules.pendingPlugins, plugins => ({ plugins: [...plugins] }))),
      clientUpdates: input => ClientModules.use(modules => modules.clientUpdates(input.revisions)),
    }),
    // One Session list answers every requested Session at once; observing each Session re-read its log per poll.
    Api.bind(threadSidebarPendingQuestionsApi, {
      active: input =>
        Effect.gen(function* () {
          if (input.sessionIds.length === 0) return { sessionIds: [] }
          const candidates = new Set<string>(input.sessionIds)
          const sessions = yield* SidebarHost.use(host => host.sessions)
          return { sessionIds: sessions.filter(item => candidates.has(item.sessionId) && item.pendingQuestions > 0).map(item => item.sessionId) }
        }),
    }),
    Api.bind(threadSidebarAttentionApi, {
      state: () => ThreadAttention.use(attention => attention.snapshot),
      changesSince: input => ThreadAttention.use(attention => attention.changesSince(input.revision)),
      acknowledge: input => ThreadAttention.use(attention => attention.acknowledge(input)),
      clearUnread: input => ThreadAttention.use(attention => attention.clearUnread(input)),
      clearUnreadMany: input => ThreadAttention.use(attention => attention.clearUnreadMany(input.entries)),
      markUnread: input => ThreadAttention.use(attention => attention.markUnread(input)),
      markUnreadMany: input => ThreadAttention.use(attention => attention.markUnreadMany(input.sessionIds)),
      migrate: input => ThreadAttention.use(attention => attention.migrate(input.entries)),
      writeDelta: input => ThreadAttention.use(attention => attention.writeDelta(input)),
      failedTurns: () => FailedTurns.use(failed => Effect.map(failed.list, sessions => ({ sessions: [...sessions] }))),
      writeCapabilities: (): Effect.Effect<{ readonly deltaVersion: 1 }> => Effect.succeed({ deltaVersion: 1 }),
    }),
    Api.bind(threadSidebarSessionArchiveApi, {
      status: input =>
        SidebarHost.use(host =>
          Effect.map(host.archivedSessionIds, archived => {
            const requested = new Set(input.sessionIds)
            return { archivedSessionIds: archived.filter(sessionId => requested.has(sessionId)) }
          }),
        ),
    }),
    Api.bind(threadActionsApi, {
      list: (input, call) => ThreadActions.use(actions => actions.list({ input, caller: call.caller })),
      status: (input, call) => ThreadActions.use(actions => actions.status({ input, caller: call.caller })),
      references: (input, call) => ThreadActions.use(actions => actions.references({ input, caller: call.caller })),
      archive: (input, call) =>
        ThreadActions.use(actions => actions.archive({ input, caller: call.caller })).pipe(
          // An archived thread neither notifies nor is notified: drop its edges with the archive, not at the next notice.
          Effect.tap(result =>
            result.status === 'archived'
              ? ThreadSubscriptions.use(subscriptions => subscriptions.prune(new Set([result.sessionId]))).pipe(Effect.ignore)
              : Effect.void,
          ),
        ),
      unarchive: (input, call) => ThreadActions.use(actions => actions.unarchive({ input, caller: call.caller })),
      settle: (input, call) => ThreadActions.use(actions => actions.settle({ input, caller: call.caller })),
      unsettle: (input, call) => ThreadActions.use(actions => actions.unsettle({ input, caller: call.caller })),
      pin: (input, call) => ThreadActions.use(actions => actions.pin({ input, caller: call.caller })),
      unpin: (input, call) => ThreadActions.use(actions => actions.unpin({ input, caller: call.caller })),
      rename: (input, call) => ThreadActions.use(actions => actions.rename({ input, caller: call.caller })),
      fork: (input, call) => ThreadActions.use(actions => actions.fork({ input, caller: call.caller })),
      continueIn: (input, call) => ThreadActions.use(actions => actions.continueIn({ input, caller: call.caller })),
      create: (input, call) => ThreadActions.use(actions => actions.create({ input, caller: call.caller })),
      prompt: (input, call) => ThreadActions.use(actions => actions.prompt({ input, caller: call.caller })),
      stop: (input, call) => ThreadActions.use(actions => actions.stop({ input, caller: call.caller })),
      selectModel: (input, call) => ThreadActions.use(actions => actions.selectModel({ input, caller: call.caller })),
      fanOut: (input, call) => ThreadActions.use(actions => actions.fanOut({ input, caller: call.caller })),
      projectList: () => ThreadActions.use(actions => actions.projectList()),
      projectRegister: (input, call) => ThreadActions.use(actions => actions.projectRegister({ input, caller: call.caller })),
      projectRename: (input, call) => ThreadActions.use(actions => actions.projectRename({ input, caller: call.caller })),
      projectDelete: (input, call) => ThreadActions.use(actions => actions.projectDelete({ input, caller: call.caller })),
      projectReorder: (input, call) => ThreadActions.use(actions => actions.projectReorder({ input, caller: call.caller })),
      move: (input, call) => ThreadActions.use(actions => actions.move({ input, caller: call.caller })),
    }),
    Api.bind(threadQueueApi, threadQueueHandlers),
    Api.bind(threadViewsApi, {
      list: () => ThreadViews.use(views => views.list),
      get: input => ThreadViews.use(views => views.get(input)),
      create: input => ThreadViews.use(views => views.create(input)),
      update: input => ThreadViews.use(views => views.update(input)),
      delete: input => ThreadViews.use(views => views.delete(input)),
      move: input => ThreadViews.use(views => views.move(input)),
      select: input => ThreadViews.use(views => views.select(input)),
    }),
    Api.bind(threadSidebarTreeApi, {
      get: () => SidebarTrees.use(trees => trees.get),
      panelsAvailable: () => SidebarTrees.use(trees => trees.panelsAvailable),
      reportPanels: input => SidebarTrees.use(trees => trees.reportPanels(input)),
      folderCreate: input => SidebarTrees.use(trees => trees.folderCreate(input)),
      folderUpdate: input => SidebarTrees.use(trees => trees.folderUpdate(input)),
      folderMove: input => SidebarTrees.use(trees => trees.folderMove(input)),
      folderDelete: input => SidebarTrees.use(trees => trees.folderDelete(input)),
      folderRestore: input => SidebarTrees.use(trees => trees.folderRestore(input)),
      panelAdd: input => SidebarTrees.use(trees => trees.panelAdd(input)),
      panelMove: input => SidebarTrees.use(trees => trees.panelMove(input)),
      panelRemove: input => SidebarTrees.use(trees => trees.panelRemove(input)),
      reset: () => SidebarTrees.use(trees => trees.reset),
    }),
    Api.bind(threadSubscriptionsApi, {
      state: (input, call) => ThreadSubscriptionActions.use(actions => actions.state(input, call.caller)),
      subscribe: (input, call) => ThreadSubscriptionActions.use(actions => actions.subscribe(input, call.caller)),
      unsubscribe: (input, call) => ThreadSubscriptionActions.use(actions => actions.unsubscribe(input, call.caller)),
    }),
    Api.bind(userNotificationApi, {
      send: (input, call) => UserNotifications.use(notifications => notifications.send(input, call.caller)),
      acknowledge: input => UserNotifications.use(notifications => notifications.acknowledge(input)),
    }),
    Api.bind(threadSidebarAutoSettleApi, {
      status: () => AutoSettle.use(autoSettle => autoSettle.status),
      requestSettle: input => AutoSettle.use(autoSettle => autoSettle.requestSettle(input)),
    }),
    Api.bind(threadSidebarSettledApi, {
      read: () => SettledStore.use(store => store.snapshot),
      change: input =>
        SettledStore.use(store =>
          Effect.andThen(
            store.update(status => ({ status: SettledThreadsModel.applyChange(status, input), result: undefined })),
            store.snapshot,
          ),
        ),
    }),
  ],
})
