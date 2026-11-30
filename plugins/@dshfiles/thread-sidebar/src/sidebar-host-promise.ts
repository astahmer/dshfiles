import type { Context as CordisContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-cmdline'
import type {} from '@deepseek-ai/dsh-jobs'
import { MessageId } from '@deepseek-ai/dsh-llm/brand'
import type {} from '@deepseek-ai/dsh-session-query'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-user-questions'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { isApiOwnerMissing } from '@dshfiles/dshx/api'
import { HostContext } from '@dshfiles/dshx/effect'
import { createHostApiClient } from '@dshfiles/dshx/host'
import { jjIntegrationApi } from '@dshfiles/jj-integration/api'
import { Context, Effect, Layer, Option, Schema } from 'effect'
import type { RebasedThread } from './rebased-threads.js'
import { HostCallFailed, HostCapabilityMissing } from './sidebar-errors.js'
import { threadSidebarModelRouteProjection } from './subagent-provenance/projection.js'
import type {} from '@deepseek-ai/dsh-schedule'
import type { ScheduleRecord } from '@deepseek-ai/dsh-schedule'
import { loadThreadDirectories } from './thread-directories-promise.js'
import type { ScannedReminder } from './reminder-wake.js'
import { type ThreadDirectories, WorkspacePaths } from '@dshfiles/vcs-provider-port/workspace-attribution'

type SessionListItem = Awaited<ReturnType<CordisContext['sessionController']['list']>>['items'][number]

/** One Session as the sidebar's Host verbs read it. */
export interface HostSession {
  readonly sessionId: string
  readonly running: boolean
  readonly blank: boolean
  readonly updatedAt: number
  readonly parentSessionId: string | undefined
  readonly pendingQuestions: number
  /** An Agent of this Host holds the Session: only such a Session's question can still be answered here. */
  readonly live: boolean
  readonly cwd: string | undefined
  /** Its goal projection says `active`: the goal driver will continue it, or a lead expects it to. */
  readonly activeGoal: boolean
}

export interface HostWorkspace {
  readonly workspaceId: WorkspaceId
  readonly path: string
  readonly sessionIds: readonly SessionId[]
}

/** A stored Session's header fields the subagent roll-up reads. */
export interface StoredSessionHeader {
  readonly subagent: boolean
  readonly parentSessionId: string | undefined
}

export type QueueAction = { readonly kind: 'remove' } | { readonly kind: 'steer' } | { readonly kind: 'edit'; readonly text: string }

const PROMPT_TIMEOUT = '15 seconds'

/** The goal summary a list row carries when the goal plugin is installed; only the phase is read. */
const goalSummarySchema = Schema.Struct({ goal: Schema.Struct({ goal: Schema.Struct({ phase: Schema.String }) }) })

const decodeGoalSummary = Schema.decodeUnknownOption(goalSummarySchema)

const hasActiveGoal = (item: SessionListItem): boolean =>
  Option.match(decodeGoalSummary(item.projections?.values), { onNone: () => false, onSome: summary => summary.goal.goal.phase === 'active' })

const hostSession = (item: SessionListItem): HostSession => ({
  sessionId: String(item.sessionId),
  running: item.running,
  blank: item.blank,
  updatedAt: item.updatedAt,
  parentSessionId: item.parentSessionId === undefined ? undefined : String(item.parentSessionId),
  pendingQuestions: item.projections?.values.userQuestions?.active.length ?? 0,
  live: item.agentAvailable,
  cwd: item.cwd,
  activeGoal: hasActiveGoal(item),
})

/**
 * The DSH Host services the sidebar reads and drives, typed as Effects: the live Agents, the Session controller, the
 * workspace registry, Session persistence and the process exit hook. The only holder of the Cordis services here.
 */
export class SidebarHost extends Context.Service<
  SidebarHost,
  {
    readonly runningSessionIds: Effect.Effect<ReadonlyArray<string>>
    /** Background jobs still running or stopping, owned by a live Agent or by nobody. */
    readonly runningJobCount: Effect.Effect<number>
    /** Sessions whose own background jobs still run or stop: an idle Agent with a job out is still working. */
    readonly workingJobSessionIds: Effect.Effect<ReadonlyArray<string>>
    /** Active reminders per target Session, read from the Schedule service; empty when it is not installed. */
    readonly reminders: Effect.Effect<ReadonlyArray<ScannedReminder>, HostCallFailed>
    readonly sessions: Effect.Effect<ReadonlyArray<HostSession>, HostCallFailed>
    readonly workspaces: Effect.Effect<ReadonlyArray<HostWorkspace>>
    /** Where the VCS providers put the registered projects' thread workspaces; empty without a provider. */
    readonly threadDirectories: Effect.Effect<ThreadDirectories>
    readonly archivedSessionIds: Effect.Effect<ReadonlyArray<string>>
    readonly pinnedSessionIds: Effect.Effect<ReadonlyArray<string>>
    readonly flushPersistence: Effect.Effect<void, HostCapabilityMissing | HostCallFailed>
    readonly queuePrompt: (input: {
      readonly requestId: string
      readonly sessionId: string
      readonly text: string
    }) => Effect.Effect<void, HostCapabilityMissing | HostCallFailed>
    readonly updateQueue: (input: {
      readonly sessionId: string
      readonly itemId: string
      readonly action: QueueAction
    }) => Effect.Effect<void, HostCapabilityMissing | HostCallFailed>
    /** jj-integration's thread workspaces, or none when it is not installed. */
    readonly rebasedThreads: Effect.Effect<Option.Option<ReadonlyArray<RebasedThread>>, HostCallFailed>
    /** The DSH process exit hook, present only where DSH may exit on a plugin's request. */
    readonly appExit: Option.Option<(code: number) => void>
    /** A stored Session's header; none without Session persistence or before the Session is written. */
    readonly sessionHeader: (sessionId: string) => Effect.Effect<Option.Option<StoredSessionHeader>, HostCallFailed>
    /** The non-empty titles of every listed Session, from one list read that names the title projection. */
    readonly sessionTitles: Effect.Effect<ReadonlyMap<string, string>, HostCapabilityMissing | HostCallFailed>
    /** Stop every running job these Sessions own, through the job registry's owner fence; answers the ids stopped. */
    readonly stopJobs: (input: { readonly sessionIds: ReadonlyArray<string>; readonly reason: string }) => Effect.Effect<ReadonlyArray<string>>
    /** Restore one archived Session through the Workspace controller: the only owner of the archived set. */
    readonly unarchiveSession: (sessionId: string) => Effect.Effect<void, HostCallFailed>
    /** Deliver one reminder now through the Schedule service; nothing to do where it is not installed. */
    readonly runReminder: (id: ScheduleRecord['id']) => Effect.Effect<void, HostCallFailed>
  }
>()('@dshfiles/thread-sidebar/SidebarHost') {
  static readonly layer = Layer.effect(
    SidebarHost,
    Effect.gen(function* () {
      const host = yield* HostContext
      const ctx = host.ctx
      const jj = createHostApiClient(ctx, jjIntegrationApi, host.packageId)
      const call = <A>(operation: string, run: (signal: AbortSignal) => Promise<A>) =>
        Effect.tryPromise({ try: run, catch: cause => new HostCallFailed({ operation, cause }) })
      const controller = Effect.suspend(() => {
        const service = ctx.get('sessionController')
        return service === undefined ? Effect.fail(new HostCapabilityMissing({ capability: 'session-controller' })) : Effect.succeed(service)
      })
      return SidebarHost.of({
        runningSessionIds: Effect.sync(() => [
          ...new Set(
            ctx.agents
              .list()
              .filter(agent => agent.status === 'running')
              .map(agent => String(agent.id)),
          ),
        ]),
        runningJobCount: Effect.sync(() => {
          const jobs = ctx.get('jobs')
          if (jobs === undefined || jobs === null) return 0
          const callers = [undefined, ...new Set(ctx.agents.list().map(agent => SessionId(String(agent.id))))]
          const running = new Set(
            callers.flatMap(caller => jobs.list(caller).flatMap(job => (job.status === 'running' || job.status === 'stopping' ? [String(job.id)] : []))),
          )
          return running.size
        }),
        workingJobSessionIds: Effect.sync(() => {
          const jobs = ctx.get('jobs')
          if (jobs === undefined || jobs === null) return []
          return [
            ...new Set(
              ctx.agents.list().flatMap(agent => {
                const sessionId = String(agent.id)
                const working = jobs.list(SessionId(sessionId)).some(job => job.owner === sessionId && (job.status === 'running' || job.status === 'stopping'))
                return working ? [sessionId] : []
              }),
            ),
          ]
        }),
        reminders: Effect.suspend((): Effect.Effect<ReadonlyArray<ScannedReminder>, HostCallFailed> => {
          const schedule = ctx.get('schedule')
          if (schedule === undefined) return Effect.succeed<ReadonlyArray<ScannedReminder>>([])
          return Effect.tryPromise({
            try: async () =>
              (await schedule.catalog()).flatMap((entry): ReadonlyArray<ScannedReminder> => {
                if (entry.target.kind !== 'session') return []
                const scheduledAt = Date.parse(entry.scheduledAt)
                if (!Number.isFinite(scheduledAt)) return []
                return [{ id: entry.id, sessionId: String(entry.target.sessionId), scheduledAt, active: entry.status === 'active' }]
              }),
            catch: cause => new HostCallFailed({ operation: 'list schedule tasks', cause }),
          }).pipe(Effect.withSpan('host reminders list'))
        }),
        sessions: call('list sessions', signal => ctx.sessionController.list({}, signal)).pipe(
          Effect.map(listed => listed.items.map(hostSession)),
          Effect.withSpan('host sessions list'),
        ),
        workspaces: Effect.sync(() =>
          ctx.workspaceRegistry.list().map(workspace => ({ workspaceId: workspace.id, path: workspace.path, sessionIds: [...workspace.sessionIds] })),
        ),
        threadDirectories: Effect.suspend(() =>
          loadThreadDirectories({
            ctx,
            packageId: host.packageId,
            projectPaths: WorkspacePaths.projects({ rows: ctx.workspaceRegistry.list() }).map(workspace => workspace.path),
          }),
        ),
        sessionHeader: sessionId =>
          Effect.suspend(() => {
            const persistence = ctx.get('sessionPersistence')
            if (persistence === undefined) return Effect.succeed(Option.none())
            return call('stat session', signal => persistence.stat(SessionId(sessionId), { signal })).pipe(
              Effect.map(snapshot =>
                Option.fromUndefinedOr(snapshot?.header).pipe(
                  Option.map(header => ({
                    subagent: header.origin === 'subagent',
                    parentSessionId: header.parentSession === undefined ? undefined : String(header.parentSession),
                  })),
                ),
              ),
            )
          }),
        sessionTitles: Effect.gen(function* () {
          const service = yield* controller
          // The controller fills only the projections a request names (jj-integration asks the same way); the request type
          // does not list the field, so it travels as a plain object.
          const request: Parameters<typeof service.list>[0] & { readonly projections: readonly string[] } = { projections: ['title'] }
          const listed = yield* call('list session titles', signal => service.list(request, signal))
          return new Map(
            listed.items.flatMap(item => {
              const title = item.projections?.values.title
              return typeof title === 'string' && title.trim() !== '' ? [[String(item.sessionId), title.trim()] as const] : []
            }),
          )
        }),
        archivedSessionIds: Effect.sync(() => [...ctx.workspaceRegistry.archivedSessionIds]),
        pinnedSessionIds: Effect.sync(() => [...ctx.workspaceRegistry.pinnedSessionIds]),
        flushPersistence: Effect.suspend((): Effect.Effect<void, HostCapabilityMissing | HostCallFailed> => {
          const persistence = ctx.get('sessionPersistence')
          if (persistence === undefined) return Effect.fail(new HostCapabilityMissing({ capability: 'session-persistence' }))
          return call('flush session persistence', () => persistence.flush())
        }).pipe(Effect.withSpan('host persistence flush')),
        queuePrompt: Effect.fn('host prompt queue')(function* (input) {
          const service = yield* controller
          yield* call('queue the resume prompt', signal =>
            service.prompt(
              {
                // SAFETY: the recovery file's schema validated this request id as a UUID before it was branded here.
                requestId: input.requestId as SessionRequestId,
                sessionId: SessionId(input.sessionId),
                mode: 'queue',
                content: [{ type: 'text', text: input.text }],
              },
              signal,
            ),
          ).pipe(
            Effect.timeoutOrElse({ duration: PROMPT_TIMEOUT, orElse: () => Effect.fail(new HostCallFailed({ operation: 'queue the resume prompt in time' })) }),
          )
        }),
        updateQueue: Effect.fn('host queue update')(function* (input) {
          const service = yield* controller
          const action = input.action.kind === 'edit' ? { kind: 'edit' as const, content: [{ type: 'text' as const, text: input.action.text }] } : input.action
          yield* call('change the queued message', () =>
            service.updateQueue({ sessionId: SessionId(input.sessionId), itemId: MessageId(input.itemId), action }),
          )
        }),
        rebasedThreads: call('read jj thread workspaces', () => jj.repositories({})).pipe(
          Effect.map((view): Option.Option<ReadonlyArray<RebasedThread>> => Option.some(view.repositories.flatMap(repository => repository.threads))),
          Effect.catchTag('HostCallFailed', error =>
            error.cause instanceof Error && isApiOwnerMissing(error.cause) ? Effect.succeed(Option.none()) : Effect.fail(error),
          ),
          Effect.withSpan('host jj threads read'),
        ),
        appExit: Option.fromNullishOr(ctx.appExit),
        stopJobs: Effect.fn('host jobs stop')(function* (input) {
          const jobs = ctx.get('jobs')
          if (jobs === undefined || jobs === null) return []
          const owned = input.sessionIds.flatMap(sessionId =>
            jobs
              .list(SessionId(sessionId))
              .filter(job => job.owner === sessionId && job.status === 'running')
              .map(job => ({ sessionId, jobId: job.id })),
          )
          const stopped = yield* Effect.forEach(owned, job =>
            Effect.try(() => jobs.kill(job.jobId, SessionId(job.sessionId), input.reason)).pipe(
              Effect.map(outcome => (outcome === 'requested' ? [String(job.jobId)] : [])),
              Effect.catch(error => Effect.as(Effect.logWarning(`thread-sidebar: could not stop job ${job.jobId}`, error), [])),
            ),
          )
          return stopped.flat()
        }),
        unarchiveSession: Effect.fn('host session unarchive')(function* (sessionId) {
          yield* call('unarchive session', () => ctx.workspaceController.unarchiveSession({ sessionId: SessionId(sessionId) }))
        }),
        runReminder: Effect.fn('host reminder run')(function* (id) {
          const schedule = ctx.get('schedule')
          if (schedule === undefined) return
          yield* call('run reminder', () => schedule.run({ id }))
        }),
      })
    }),
  )
}

/** The provenance projection that labels a subagent with the model route it ran on. */
export const modelRouteProjection = Layer.effectDiscard(
  Effect.gen(function* () {
    const { ctx } = yield* HostContext
    yield* Effect.acquireRelease(
      Effect.promise(() => ctx.sessionProjections.register(threadSidebarModelRouteProjection)),
      handle => Effect.promise(() => handle.dispose()),
    )
  }),
)
