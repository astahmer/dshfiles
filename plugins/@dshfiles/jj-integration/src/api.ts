import type { ApiMethodOptions, ApiToolExposure } from '@dshfiles/dshx/api'
import { defineApi, event, method as defineMethod } from '@dshfiles/dshx/api'
import {
  jjRepositoriesEffectSchema,
  jjRevisionEffectSchema,
  jjThreadEffectSchema,
  jjThreadsApiIdentity,
  type JjRepositoryView,
  type JjRevisionView,
  type JjThreadView,
} from '@dshfiles/multi-host/api'
import { Schema } from 'effect'
import { managedThreadWorkspaceName } from './thread-workspace-name.js'
import {
  cancelQueuedLandOutputSchema,
  cleanupKindSchema,
  cleanupTargetSchema,
  classifyWorkspacesInputSchema,
  classifyWorkspacesOutputSchema,
  destinationInputSchema,
  destinationSchema,
  emptyInputSchema,
  integrationProgressOutputSchema,
  isolatedWorkspaceSchema,
  noFolderOutputSchema,
  ownWorkspaceForInputSchema,
  ownWorkspaceForOutputSchema,
  pathInputSchema,
  projectBookmarkOutputSchema,
  projectsOutputSchema,
  setProjectBookmarkInputSchema,
  bookmarkConflictInputSchema,
  bookmarkConflictOutputSchema,
  resolveBookmarkConflictInputSchema,
  resolveBookmarkConflictOutputSchema,
  provisionInputSchema,
  provisionOutputSchema,
  queuedAtOutputSchema,
  queueLandInputSchema,
  reviewHistoryOutputSchema,
  revisionGraphOutputSchema,
  startedOutputSchema,
  workspaceSetupInputSchema,
  workspaceSetupSchema,
  workspaceSetupTaskSchema,
  cancelWorkspaceSetupInputSchema,
  workspaceSyncOutputSchema,
  workspaceSyncSchema,
} from './api-effect-schemas.js'
import { CleanupJobModel, MAX_CLEANUP_MESSAGE_LENGTH, MAX_CLEANUP_RECOVERY_LENGTH } from './cleanup-jobs.js'
import { DshUpdateModel, landImpactSchema, updateCheckSchema, updateJobSchema } from './dsh-update-model.js'
import { strictStandardSchema } from './schema.js'

/**
 * Effect-schema methods publish through `strictStandardSchema` so closed objects and excess-property rejection survive.
 */
const method = <const Input extends Schema.ConstraintDecoder<unknown>, const Output extends Schema.ConstraintDecoder<unknown>>(
  options: Omit<ApiMethodOptions<Input, Output>, 'input' | 'output' | 'tool'> & {
    readonly input: Input
    readonly output: Output
    readonly tool?: ApiToolExposure<Output['Type']>
  },
) => defineMethod({ ...options, input: strictStandardSchema(options.input), output: strictStandardSchema(options.output) })

export type ThreadRevisionView = JjRevisionView
export type ThreadView = JjThreadView
export type RepositoryView = JjRepositoryView
/** One project's main branch and the layer that chose it, as `projectBookmark` returns it. */
export type ProjectBookmarkView = typeof projectBookmarkOutputSchema.Type

/** A branch name usable as a bare revision in both jj and git: revset and option syntax stay out. */
const PLAIN_BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,254}$/u

/**
 * The project's main branch when one of `sources` chose it and it is a plain branch name, else undefined. Each caller
 * names the layers it trusts: pull requests skip `detected`, because GitHub's default branch already is origin's.
 */
export const projectMainBranch = (input: {
  readonly resolved: ProjectBookmarkView
  readonly sources: readonly ProjectBookmarkView['source'][]
}): string | undefined => (input.sources.includes(input.resolved.source) && PLAIN_BRANCH.test(input.resolved.bookmark) ? input.resolved.bookmark : undefined)

/** One line an agent reads: the branch, the layer that chose it, and every layer that could have. */
const renderProjectBookmark = (output: ProjectBookmarkView): string =>
  [
    `${output.repositoryRoot}: main branch ${output.bookmark}`,
    `chosen by ${{ project: 'the project setting', file: 'dsh.project.json', detected: 'origin’s default branch', global: 'the global setting' }[output.source]}`,
    output.override === null ? undefined : `project setting ${output.override}`,
    output.declared === null ? undefined : `dsh.project.json ${output.declared}`,
    output.detected === null ? undefined : `origin default ${output.detected}`,
    `global ${output.fallback}`,
  ]
    .filter(part => part !== undefined)
    .join(' · ')

const landResultSchema = Schema.Struct({
  status: Schema.Literals(['landed', 'nothing-to-land', 'needs-description', 'conflicted']),
  revisions: Schema.Array(jjRevisionEffectSchema),
  files: Schema.Array(Schema.String),
  bookmark: Schema.String,
  /** Where the bookmark points after rebasing; absent from a Host older than this field. */
  head: Schema.optional(jjRevisionEffectSchema),
  warning: Schema.optional(Schema.String),
  agentAsked: Schema.Boolean,
})
export type LandResult = typeof landResultSchema.Type
export type { CheckoutPlanView, LandImpactView, TextSegment, UpdateCheckView, UpdateJobView } from './dsh-update-model.js'
/** Update DSH's pure wording (headline, status facts, code runs) for the Settings section other plugins draw. */
export { DshUpdateModel } from './dsh-update-model.js'

export type WorkspaceSyncView = typeof workspaceSyncSchema.Type
export type WorkspaceSetupTask = typeof workspaceSetupTaskSchema.Type
export type WorkspaceSetup = typeof workspaceSetupSchema.Type
export type DestinationView = typeof destinationSchema.Type

export const threadWorkspaceNameEffect = Schema.String.check(Schema.isPattern(managedThreadWorkspaceName))
export const threadWorkspaceName = threadWorkspaceNameEffect

/** Cleanup requests and results are validated with Effect Schema. */
const cleanupRequestSchema = Schema.Struct({
  path: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
  olderThanHours: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(24 * 90)),
  kinds: Schema.Array(cleanupKindSchema).check(Schema.isMinLength(1), Schema.isMaxLength(6)),
  targets: Schema.optional(Schema.Array(cleanupTargetSchema).check(Schema.isMaxLength(500))),
})

/** Optional path for operations targeting the current thread workspace by default. */
const threadPathInputSchema = Schema.Struct({
  path: Schema.optional(
    Schema.String.check(Schema.isMinLength(1)).pipe(
      Schema.annotate({ description: 'Thread workspace path; defaults to this Session’s working directory or its on-demand isolated workspace.' }),
    ),
  ),
})

/** A workspace row lists at most this many processes, each named by its command alone. */
export const MAX_WORKSPACE_PROCESSES = 20
export const MAX_PROCESS_COMMAND_LENGTH = 120

const workspaceProcessSchema = Schema.Struct({
  pid: Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(1)),
  command: Schema.String.check(Schema.isMaxLength(MAX_PROCESS_COMMAND_LENGTH)),
  /** `kept-terminal` is a process with a controlling terminal (someone's shell): listed, never stopped. */
  outcome: Schema.Literals(['would-stop', 'kept-terminal', 'stopped', 'killed', 'failed']),
})
export type WorkspaceProcessView = typeof workspaceProcessSchema.Type

const cleanupWorkspaceSchema = Schema.Struct({
  repoRoot: Schema.String,
  name: Schema.String,
  path: Schema.String,
  kind: Schema.Literals(['empty', 'integrated', 'merged', 'stale', 'secondary']),
  lastUsedAt: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  missing: Schema.Boolean,
  /** Other bookmarks that each hold all of this workspace's work: why a workspace with revisions is removable. */
  integratedInto: Schema.optional(Schema.Array(Schema.String)),
  /**
   * Processes of the Host's user still running inside a thread workspace: what removal would stop (preview) or stopped
   * before removing it. Omitted when there are none, the setting stopWorkspaceProcesses is off, or the Host predates it.
   */
  processes: Schema.optional(Schema.Array(workspaceProcessSchema).check(Schema.isMaxLength(MAX_WORKSPACE_PROCESSES))),
  outcome: Schema.Literals(['would-remove', 'removed', 'has-work', 'failed']),
  message: Schema.optional(Schema.String.check(Schema.isMaxLength(MAX_CLEANUP_MESSAGE_LENGTH))),
})

const cleanupSkippedSchema = Schema.Struct({
  repoRoot: Schema.String,
  name: Schema.String,
  reason: Schema.Literals(['has-work', 'busy', 'activity-unknown', 'queued', 'too-recent', 'kind-excluded', 'working-copy-dirty', 'workspace-state-unknown']),
  /** The same reason in words, so a report says why one workspace was kept without decoding an enum. */
  message: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
})

const cleanupUntrackedSchema = Schema.Struct({
  repoRoot: Schema.String,
  name: Schema.String,
  path: Schema.String,
  modifiedAt: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  outcome: Schema.Literals(['would-remove', 'removed', 'failed']),
  message: Schema.optional(Schema.String.check(Schema.isMaxLength(MAX_CLEANUP_MESSAGE_LENGTH))),
})

const cleanupResultSchema = Schema.Struct({
  applied: Schema.Boolean,
  workspaces: Schema.Array(cleanupWorkspaceSchema),
  skipped: Schema.Array(cleanupSkippedSchema),
  /** Threads-directory folders and files no jj workspace owns, such as forgotten workspaces and stray logs. */
  untracked: Schema.Array(cleanupUntrackedSchema),
  /** Empty, undescribed revisions nothing builds on, found (and abandoned when applied) after the workspaces went. */
  emptyRevisions: Schema.Array(jjRevisionEffectSchema),
})
export type CleanupResult = typeof cleanupResultSchema.Type
export type CleanupKindView = typeof cleanupKindSchema.Type
export type CleanupTarget = typeof cleanupTargetSchema.Type

const cleanupJobSchema = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  /** `queued` waits behind the job that runs; a Host restart drops the trail with the job. */
  state: Schema.Literals(['queued', 'running', 'done', 'failed']),
  phase: Schema.Literals(['queued', 'scanning', 'removing', 'abandoning', 'done', 'failed']),
  request: Schema.Struct({
    path: Schema.NullOr(Schema.String),
    olderThanHours: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
    kinds: Schema.Array(cleanupKindSchema),
    targets: Schema.optional(Schema.Array(cleanupTargetSchema).check(Schema.isMaxLength(500))),
    /** `automatic` is the Host's interval run (setting autoCleanup); a Host from before it omits the field. */
    trigger: Schema.optional(Schema.Literals(['manual', 'automatic'])),
  }),
  /**
   * The repository that owns request.path, even when the cleanup was asked from one of its thread workspaces; null for a
   * run over every repository. A Host from before it omits the field.
   */
  repoRoot: Schema.optional(Schema.NullOr(Schema.String)),
  startedAt: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  finishedAt: Schema.NullOr(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))),
  progress: Schema.Struct({
    /** Workspaces and untracked folders the scan decided to remove; empty revisions settle only at the end. */
    total: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
    processed: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
    removed: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
    kept: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
    failed: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
    current: Schema.NullOr(Schema.String.check(Schema.isMaxLength(MAX_CLEANUP_MESSAGE_LENGTH))),
  }),
  error: Schema.NullOr(Schema.String.check(Schema.isMaxLength(MAX_CLEANUP_MESSAGE_LENGTH))),
  /** Only the newest job of each repository carries its rows, so a poll of the whole trail stays small. */
  result: Schema.NullOr(cleanupResultSchema),
  /** The safe next step after a failed job or a workspace it could not remove; never a forced removal. */
  recovery: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(MAX_CLEANUP_RECOVERY_LENGTH)))),
})
export type CleanupJobView = typeof cleanupJobSchema.Type

const describeProcesses = (processes: readonly WorkspaceProcessView[] | undefined): string =>
  processes === undefined || processes.length === 0
    ? ''
    : `; processes: ${processes.map(entry => `${entry.command} ${String(entry.pid)} ${entry.outcome}`).join(', ')}`

const describeRemoved = (workspace: CleanupResult['workspaces'][number]): string => {
  if (workspace.missing) return 'folder missing; registration forgotten'
  const kind = workspace.integratedInto === undefined ? workspace.kind : `${workspace.kind} into ${workspace.integratedInto.join(', ')}`
  return `${kind}${describeProcesses(workspace.processes)}`
}

const renderCleanup = (output: CleanupResult): string => {
  const verb = output.applied ? 'Removed' : 'Would remove'
  const removed = output.workspaces.filter(workspace => workspace.outcome === 'removed' || workspace.outcome === 'would-remove')
  const refused = output.workspaces.filter(workspace => workspace.outcome === 'has-work' || workspace.outcome === 'failed')
  return [
    `${verb} ${String(removed.length)} workspace(s)${removed.length === 0 ? '' : `: ${removed.map(workspace => `${workspace.name} (${describeRemoved(workspace)})`).join(', ')}`}.`,
    refused.length === 0 ? undefined : `Kept ${refused.map(workspace => `${workspace.name} (${workspace.message ?? workspace.outcome})`).join(', ')}.`,
    output.untracked.length === 0
      ? undefined
      : `${verb} ${String(output.untracked.length)} untracked entr(ies): ${output.untracked.map(entry => (entry.outcome === 'failed' ? `${entry.name} (failed)` : entry.name)).join(', ')}.`,
    `${output.applied ? 'Abandoned' : 'Would abandon'} ${String(output.emptyRevisions.length)} dangling empty revision(s).`,
    ...output.skipped.slice(0, 12).map(row => `${row.name}: ${row.message ?? row.reason}`),
    CleanupJobModel.skippedSummary(output),
  ]
    .filter(line => line !== undefined)
    .join('\n')
}

export const jjIntegrationApi = defineApi({
  id: jjThreadsApiIdentity.apiId,
  version: jjThreadsApiIdentity.version,
  owner: jjThreadsApiIdentity.packageId,
  methods: {
    ownWorkspaceFor: method({
      input: ownWorkspaceForInputSchema,
      output: ownWorkspaceForOutputSchema,
      description:
        'Where a new thread may start: the given workspace, unless it is a jj thread workspace another thread already uses; then a fresh thread workspace starting from its latest revision.',
    }),
    provision: method({
      input: provisionInputSchema,
      // A Host from before the destination field omits it; the client then reads the destination itself.
      output: provisionOutputSchema,
    }),
    sessionWorkspace: method({
      input: Schema.Struct({ sessionId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)) }),
      output: Schema.Struct({ path: Schema.NullOr(Schema.String) }),
      description:
        'The thread workspace a Session moved into with jj_thread_isolate (kept across DSH restarts), or null when it works in its own working directory. Read-only.',
    }),
    destination: method({
      input: destinationInputSchema,
      output: destinationSchema,
      description:
        'The jj destination of one project or thread workspace: whether it is in a jj repository, whether it is an isolated thread workspace, its owning project, the target bookmark and every available bookmark. Read-only.',
      tool: {
        name: 'jj_thread_destination',
        readOnly: true,
        render: output =>
          [
            output.vcs === 'jj' ? 'Jujutsu repository' : output.vcs === 'git' ? 'Git repository' : 'No jj or git repository',
            output.isolated ? 'isolated thread workspace' : undefined,
            `bookmark ${output.bookmark ?? 'none'}`,
            output.targetBookmark === undefined ? undefined : `main branch ${output.targetBookmark}`,
            output.bookmarks.length === 0 ? undefined : `available: ${output.bookmarks.join(', ')}`,
            output.ownedByAnotherSession === true ? 'owned by another thread' : undefined,
          ]
            .filter(part => part !== undefined)
            .join(' · '),
      },
    }),
    classifyWorkspaces: method({
      input: classifyWorkspacesInputSchema,
      output: classifyWorkspacesOutputSchema,
      description: 'Return registered workspace IDs that are confirmed secondary workspaces in an owning JJ repository.',
    }),
    projects: method({
      input: emptyInputSchema,
      output: projectsOutputSchema,
      description:
        'List registered projects (DSH Workspaces) that are real checkouts rather than thread workspaces, with their workspace id, title and path; folders that no longer exist are left out. Read-only.',
      tool: {
        name: 'jj_thread_projects',
        readOnly: true,
        render: output => output.projects.map(project => `${project.workspaceId} · ${project.title} · ${project.path}`).join('\n') || 'No registered projects.',
      },
    }),
    noFolder: method({ input: emptyInputSchema, output: noFolderOutputSchema }),
    projectBookmark: method({
      input: Schema.Struct({ path: Schema.String.check(Schema.isMinLength(1)) }),
      output: projectBookmarkOutputSchema,
      description:
        'The main branch of the project holding a path: the bookmark its thread workspaces start from, Land advances, and source control and Changes compare against, with the layer that chose it (Settings › Projects choice, dsh.project.json, origin’s default branch, or the global setting). Read-only.',
      tool: { name: 'jj_project_bookmark', readOnly: true, render: output => renderProjectBookmark(output) },
    }),
    setProjectBookmark: method({
      input: setProjectBookmarkInputSchema,
      output: projectBookmarkOutputSchema,
      description:
        'Choose the main branch of the project holding a path, as Settings › Projects does: new thread workspaces start from it, Land advances it, and source control and Changes compare against it. `bookmark: null` removes the choice so dsh.project.json, origin’s default branch or the global setting decide again (reverse it the same way). Returns the new resolution. Call only when the user asked to change that project’s main branch.',
      tool: { name: 'jj_set_project_bookmark', render: output => renderProjectBookmark(output) },
    }),
    bookmarkConflict: method({
      input: bookmarkConflictInputSchema,
      output: bookmarkConflictOutputSchema,
      description:
        'The revisions a bookmark of the project holding a path points at while it is conflicted (default: the project’s main branch), each with its full commit id and first description line; empty targets when it points at one revision. A conflicted main branch is why a thread workspace was refused. Read-only.',
      tool: {
        name: 'jj_bookmark_conflict',
        readOnly: true,
        render: output =>
          output.targets.length === 0
            ? `${output.bookmark} is not conflicted.`
            : [
                `${output.bookmark} is conflicted:`,
                ...output.targets.map(target => `${target.commitId.slice(0, 12)} · ${target.summary || '(no description)'}`),
              ].join('\n'),
      },
    }),
    resolveBookmarkConflict: method({
      input: resolveBookmarkConflictInputSchema,
      output: resolveBookmarkConflictOutputSchema,
      description:
        'Point a conflicted bookmark of the project holding a path at one of the revisions it holds (a full commit id from jj_bookmark_conflict), as the refused thread workspace’s Choose revision dialog does; the other revisions stay in the repository but leave the bookmark. Refuses a bookmark that is no longer conflicted and any revision it does not hold. Requires confirm: true. Call only when the user chose which revision to keep; never pick one yourself. The way back to the conflicted bookmark is `jj undo` in the project; `jj bookmark set <name> -r <commit>` keeps another of its revisions instead.',
      tool: { name: 'jj_resolve_bookmark_conflict', render: output => `${output.bookmark} now points at ${output.commitId.slice(0, 12)}.` },
    }),
    repositories: method({
      input: Schema.Struct({
        /** Keep only the newest revisions of each thread and add `unlandedSummary`; `threadAt` reads one thread in full. */
        revisionLimit: Schema.optional(Schema.Number.check(Schema.isInt()).check(Schema.isBetween({ minimum: 0, maximum: 10_000 }))),
      }),
      output: jjRepositoriesEffectSchema,
      description:
        'List jj repositories and their thread workspaces: each thread workspace’s name, path, owning Sessions, finished state, pending revisions, how far behind the bookmark it is, whether that work is stale, and whether it can be integrated right now. The view may be stale while a refresh runs; read-only.',
      tool: {
        name: 'jj_thread_repositories',
        readOnly: true,
        render: output => {
          const content = output.repositories
            .map(repository =>
              [
                `${repository.title} (${repository.repoRoot})${repository.workspaceId === null ? '' : ` · project ${repository.workspaceId}`}`,
                ...repository.threads.map(thread => {
                  const flags = [
                    thread.finished ? 'finished' : undefined,
                    thread.missing ? 'missing workspace' : undefined,
                    thread.canRebase === true ? 'can rebase' : thread.canRebase === false ? 'blocked' : 'activity unknown',
                    thread.stale === true ? 'stale' : undefined,
                    (thread.unlandedSummary?.total ?? thread.unlanded.length) === 0
                      ? 'no pending revisions'
                      : `${String(thread.unlandedSummary?.total ?? thread.unlanded.length)} pending`,
                    (thread.behindCount ?? (thread.behind ? 1 : 0)) === 0 ? undefined : `${String(thread.behindCount ?? 1)} behind`,
                  ].filter(flag => flag !== undefined)
                  return `  ${thread.name} · ${thread.path}${thread.sessionIds.length === 0 ? '' : ` · ${thread.sessionIds.join(', ')}`}${flags.length === 0 ? '' : ` · ${flags.join(' · ')}`}`
                }),
              ].join('\n'),
            )
            .join('\n')
          if (content.length > 0) {
            const note =
              output.refreshing === true
                ? 'A repository scan is running; listed statuses may be stale.'
                : output.refreshFailed === true
                  ? 'The last repository scan failed; listed statuses may be stale.'
                  : undefined
            return note === undefined ? content : `${note}\n${content}`
          }
          if (output.refreshing === true) return 'Repository scan is running; no cached results are available yet.'
          if (output.refreshFailed === true) return 'Repository scan failed; no cached results are available.'
          return 'No jj repositories with thread workspaces.'
        },
      },
    }),
    refreshRepositories: method({
      input: emptyInputSchema,
      output: startedOutputSchema,
      description:
        'Start a fresh jj repository and thread-status scan in the background. Returns immediately; read the repositories view for progress and results.',
      tool: {
        name: 'jj_thread_refresh_repositories',
        readOnly: true,
        render: output => (output.started ? 'Repository status scan started.' : 'A repository status scan is already running.'),
      },
    }),
    threadAt: method({
      input: Schema.Struct({
        path: Schema.String.check(Schema.isMinLength(1)),
        /** The reading Session, so integration notices stay inside its own conversation; an older Host rejects it. */
        sessionId: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128))),
      }),
      output: Schema.Struct({ thread: Schema.NullOr(jjThreadEffectSchema) }),
      description:
        'The thread workspace at a path (revisions not yet on the bookmark, conflicts, whether main moved, and whether it is safe to rebase), or null when the path is not a thread.',
    }),
    revisionGraph: method({
      input: pathInputSchema,
      output: revisionGraphOutputSchema,
      description: 'A bounded jj revision graph for the thread, configured bookmark, origin bookmark, and default workspace.',
    }),
    isolate: method({
      input: Schema.Struct({
        path: Schema.optional(
          Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)).annotate({
            description:
              'An existing thread workspace of this Session’s repository to take back instead of creating one, when this thread already worked there but status and Open in no longer find it. Refused when another thread holds it.',
          }),
        ),
      }),
      output: isolatedWorkspaceSchema,
      description:
        'Before the first code edit, call when this task needs code changes and the current Session is not already in a dedicated thread workspace. Creates one from the configured bookmark, independently of local checkout commits; the binding survives a DSH restart. The Session cwd does not change: use the returned absolute path for every subsequent file operation and shell workdir. Relative @ file references still resolve against the original Session cwd; use absolute thread-workspace paths for file references. No commit or rebase occurs.',
      tool: {
        name: 'jj_thread_isolate',
        render: output =>
          `${output.created ? 'Created' : 'Already in'} isolated jj workspace ${output.name} at ${output.path}. Use that absolute path for all subsequent file operations and shell workdir. Relative @ file references still resolve against the original Session cwd; use absolute thread-workspace paths for references. Thread status and rebase tools will target this workspace automatically.`,
      },
    }),
    land: method({
      input: Schema.Struct({
        path: Schema.String.check(Schema.isMinLength(1)),
        sessionId: Schema.optional(Schema.String),
        bookmark: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
      }),
      output: landResultSchema,
      description:
        'Rebase the thread at a path: move its described revisions onto the selected bookmark (the configured bookmark by default) and advance it. Never pushes. Refuses while any Session working in that jj workspace is running or waiting for input, and names them; the calling agent may rebase its own thread once it resolved a handed-back problem.',
    }),
    queueLand: method({
      input: queueLandInputSchema,
      output: queuedAtOutputSchema,
      description:
        'Queue an integration of the thread at a path that runs as soon as every Session working in that jj workspace is idle and no question waits. The rebase itself keeps every guard of `land`; cancelQueuedLand undoes the request until it starts.',
    }),
    cancelQueuedLand: method({
      input: pathInputSchema,
      output: cancelQueuedLandOutputSchema,
      description: 'Cancel a queued integration. Refused with `integrating` once its rebase has started.',
    }),
    integrationProgress: method({
      input: pathInputSchema,
      output: integrationProgressOutputSchema,
      description: 'Read the current phase of a UI-triggered thread integration operation.',
    }),
    reviewHistory: method({
      input: pathInputSchema,
      output: reviewHistoryOutputSchema,
      description: 'Read the persistent review ranges recorded when this thread landed, even after its workspace folder was removed.',
      tool: {
        name: 'jj_thread_review_history',
        readOnly: true,
        render: output =>
          output.integrations
            .filter(record => record.baseChangeId !== undefined && record.tipChangeId !== undefined)
            .map(record => `${record.baseChangeId}..${record.tipChangeId} · ${new Date(record.at).toISOString()}`)
            .join('\\n') || 'No exact saved review ranges. Older integrations may lack a stored base change ID.',
      },
    }),
    threadStatus: method({
      input: threadPathInputSchema,
      output: Schema.Struct({ bookmark: Schema.String, thread: Schema.NullOr(jjThreadEffectSchema) }),
      description:
        'Show this thread’s jj workspace: its revisions not yet on the project’s main branch (Settings › Projects), conflicts, whether the bookmark moved since its last rebase, and whether it is safe to rebase now. Read-only.',
      tool: {
        name: 'jj_thread_status',
        readOnly: true,
        render: output =>
          output.thread === null
            ? 'This Session does not run in a thread workspace; it works directly in the repository checkout.'
            : JSON.stringify({ bookmark: output.bookmark, ...output.thread }),
      },
    }),
    landThread: method({
      input: Schema.Struct({ ...threadPathInputSchema.fields, bookmark: Schema.optional(Schema.String.check(Schema.isMinLength(1))) }),
      output: Schema.Struct({ summary: Schema.String, result: Schema.NullOr(landResultSchema) }),
      description:
        'Integrate this thread’s described work into the project’s main branch (Settings › Projects) unless another bookmark is named: rebase the thread revisions onto the current bookmark tip, then advance the bookmark to the new tip. Existing bookmark ancestry stays intact; nothing is pushed. An agent calling it for its own thread is exempt from its own running session, while every other thread session must be idle and free of pending questions. It refuses undescribed revisions and reports conflicts. Call only when the user asked to integrate this thread’s work.',
      tool: { name: 'jj_thread_rebase', render: output => output.summary },
    }),
    landImpact: method({
      input: Schema.Struct({ path: Schema.String.check(Schema.isMinLength(1)) }),
      output: landImpactSchema,
      description:
        'Try this change live: what landing the thread workspace at a path would change in the running DSH, read only. Plans moving the checkout DSH runs from to the thread’s newest landable commit with `dshx checkout plan`: files, reinstalls, which plugins hot-reload (client bundle only) and which need Restart when idle (Host bundle or manifest changed). It never lands, syncs or restarts.',
      tool: { name: 'jj_thread_land_impact', readOnly: true, render: DshUpdateModel.renderImpact },
    }),
    workspaceSetup: method({
      input: workspaceSetupInputSchema,
      output: workspaceSetupSchema,
      description:
        'Prepare a new thread workspace with the trusted setup actions this project flags: dispatch each once through the durable project-check queue and report their phases. Runs nothing outside a thread workspace of a local repository, and nothing from dsh.project.json. Call only when the user asked to start that setup.',
      tool: {
        name: 'jj_workspace_setup',
        render: output =>
          output.tasks.length === 0
            ? 'No trusted setup action is flagged for a new workspace of this project.'
            : output.tasks.map(task => `${task.label}: ${task.status} (${task.phase})`).join('\n'),
      },
    }),
    cancelWorkspaceSetup: method({
      input: cancelWorkspaceSetupInputSchema,
      output: workspaceSetupSchema,
      description:
        'Cancel one queued or running setup action of a thread workspace. The durable task reports cancelled only after its process group exits, and effects applied before cancellation are not undone. Call only when the user asked to stop it.',
      tool: { name: 'jj_cancel_workspace_setup', render: output => output.tasks.map(task => `${task.label}: ${task.status}`).join('\n') },
    }),
    workspaceSync: method({
      input: emptyInputSchema,
      output: workspaceSyncOutputSchema,
      description:
        'State of the last sync of the DSH checkout onto main after a rebase: queued, running, done or failed, which plugins were rebuilt, conflicts, and whether DSH needs a restart. Read-only.',
      tool: {
        name: 'jj_thread_workspace_sync',
        readOnly: true,
        render: output =>
          output.sync === null
            ? 'No checkout sync has run yet.'
            : [
                `checkout sync ${output.sync.state}`,
                output.sync.status === null ? undefined : output.sync.status,
                output.sync.pluginsRebuilt.length === 0 ? undefined : `rebuilt ${output.sync.pluginsRebuilt.join(', ')}`,
                output.sync.conflicts.length === 0 ? undefined : `conflicts ${output.sync.conflicts.join(', ')}`,
                output.sync.restartNeeded ? 'DSH restart needed' : 'no restart needed',
                output.sync.message ?? undefined,
              ]
                .filter(part => part !== undefined)
                .join(' · '),
      },
    }),
    updateCheck: method({
      input: Schema.Struct({
        fetch: Schema.optional(
          Schema.Boolean.pipe(Schema.annotate({ description: 'Fetch the remote first (network). Default true; false reads what is already fetched.' })),
        ),
      }),
      output: updateCheckSchema,
      description:
        "Update DSH, check: fetch the bookmark's remote copy (main@origin) for the jj checkout DSH runs from and list What's new (revisions it lacks), what moving onto them would install, rebuild and hot-reload, whether DSH would need a restart, and the last update job. Fetching moves no files and never fast-forwards the bookmark. Read-only.",
      tool: { name: 'dsh_update_check', readOnly: true, render: DshUpdateModel.render },
    }),
    updateApply: method({
      input: Schema.Struct({ confirm: Schema.Literal(true) }),
      output: Schema.Struct({ job: Schema.NullOr(updateJobSchema), check: updateCheckSchema }),
      description:
        "Update DSH, apply: in the background, fetch, fast-forward the bookmark to its remote copy (only when it is a strict ancestor; diverged history is refused with the exact commands), then bring the checkout DSH runs from onto it with `dshx checkout sync` (keeps its undescribed local edits, refuses described local work, reinstalls and rebuilds what changed). Never pushes and never restarts DSH: when a Host bundle changed it reports a restart is needed, which the user applies with Restart when idle. Requires confirm: true. Call only when the user asked to update DSH; dsh_update_check shows the job's progress.",
      tool: { name: 'dsh_update_apply', render: output => DshUpdateModel.render(output.check) },
    }),
    discard: method({
      input: Schema.Struct({ path: Schema.String.check(Schema.isMinLength(1)), force: Schema.Boolean }),
      output: Schema.Struct({ status: Schema.Literals(['discarded', 'has-work']), revisions: Schema.Array(jjRevisionEffectSchema) }),
      description:
        'Remove one thread workspace: forget its jj workspace and its DSH project registration. Unlanded revisions are kept unless force is true, which abandons them. Call only when the user asked to remove that thread workspace.',
      tool: {
        name: 'jj_thread_discard',
        render: output =>
          output.status === 'discarded'
            ? 'Removed that thread workspace and its project registration.'
            : `Refused: ${String(output.revisions.length)} unlanded revision(s) remain (${output.revisions
                .map(revision => revision.description || revision.changeId)
                .join('; ')}). Ask the user before passing force: true.`,
      },
    }),
    discardMany: method({
      input: Schema.Struct({
        paths: Schema.Array(Schema.String.check(Schema.isMinLength(1))).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
        force: Schema.Boolean,
        confirm: Schema.Literal(true),
      }),
      output: Schema.Struct({
        results: Schema.Array(
          Schema.Struct({
            path: Schema.String,
            status: Schema.Literals(['discarded', 'has-work', 'error']),
            revisions: Schema.Array(jjRevisionEffectSchema),
            error: Schema.NullOr(Schema.String),
          }),
        ),
      }),
      description:
        'Remove up to 100 specified thread workspaces in one request. Each target follows jj_thread_discard rules: with force false, unlanded revisions are kept; force true abandons them. Requires confirm: true as explicit opt-in, and force: true only when the user explicitly authorized abandoning unlanded work. Each target reports its own result and failures do not prevent later targets. Call only when the user asked to remove these workspaces.',
      tool: {
        name: 'jj_thread_discard_many',
        render: output =>
          output.results
            .map(result =>
              result.status === 'discarded'
                ? `Removed ${result.path}.`
                : result.status === 'has-work'
                  ? `Kept ${result.path}: ${String(result.revisions.length)} unlanded revision(s).`
                  : `Failed ${result.path}: ${result.error ?? 'unknown error'}`,
            )
            .join('\n'),
      },
    }),
    cleanupWorkspaces: method({
      input: Schema.Struct({ ...cleanupRequestSchema.fields, apply: Schema.Boolean }),
      output: cleanupResultSchema,
      description:
        'Remove idle workspaces, then abandon empty undescribed revisions nothing builds on. A thread workspace qualifies when it is of a listed kind (empty: never landed; integrated: landed, or all its work held by one other local bookmark, named in integratedInto and kept; stale: pending work the bookmark moved past and nobody changed for the stale window, only ever removed when stale is listed), unused longer than olderThanHours, with no live, waiting or unreadable Session and no queued integration. Secondary JJ checkouts are opt-in: a present one must be idle and clean with no unlanded work, outside the primary checkout and threads directory; a missing one is only forgotten, its path never deleted. untracked removes threads-directory entries no workspace owns. targets limits removal to matching preview rows. Working-copy files are snapshotted first; unlanded work is never forced except stale work the stale kind selected. apply: false previews; apply: true only when the user asked to clean up.',
      tool: { name: 'jj_thread_cleanup', render: renderCleanup },
    }),
    startCleanup: method({
      input: cleanupRequestSchema,
      output: Schema.Struct({ job: cleanupJobSchema }),
      description:
        'Start removing idle workspaces in the background. Returns at once with the job, so a UI click never waits on node_modules deletion; cleanupJobs reports its progress and outcome, and the newest job carries the full result. The same scope already queued or running is returned instead of queued twice. Secondary JJ workspaces are manual-only and opt-in; cleanupWorkspaces documents their safety checks. Call only when the user asked to clean up.',
    }),
    cleanupJobs: method({
      input: Schema.Struct({
        path: Schema.optional(
          Schema.String.annotate({
            description: 'A project or one of its thread workspaces: only the cleanup jobs of the repository that owns it, plus runs over every repository.',
          }),
        ),
      }),
      output: Schema.Struct({
        /** The repository `path` was traced to; null without a path or when it belongs to no known repository. */
        repoRoot: Schema.optional(Schema.NullOr(Schema.String)),
        jobs: Schema.Array(cleanupJobSchema).check(Schema.isMaxLength(32)),
      }),
      description:
        'Progress and recent trail of background workspace cleanup jobs, newest first: state, phase, owning repository, counts, the item in flight, the failure with its safe recovery, and the full result of the newest job of each repository. Pass path to see one project’s jobs, including those asked from its thread workspaces. Read-only.',
      tool: {
        name: 'jj_thread_cleanup_jobs',
        readOnly: true,
        render: output =>
          output.jobs
            .map(job => {
              const progress = `${String(job.progress.processed)}/${String(job.progress.total)} processed`
              const running = job.progress.current === null ? '' : ` · removing ${job.progress.current}`
              const failure = job.error === null ? '' : ` · ${job.error}`
              const result = job.result === null ? '' : ` · ${renderCleanup(job.result).replaceAll('\n', ' · ')}`
              const trigger = job.request.trigger === 'automatic' ? ' · automatic' : ''
              const repository = job.repoRoot === undefined || job.repoRoot === null ? '' : ` · ${job.repoRoot}`
              const recovery = job.recovery === undefined || job.recovery === null ? '' : ` · Recovery: ${job.recovery}`
              return `${job.id}${trigger}${repository} · ${job.state}/${job.phase} · ${progress} · ${String(job.progress.removed)} removed, ${String(job.progress.kept)} kept, ${String(job.progress.failed)} failed${running}${failure}${result}${recovery}`
            })
            .join('\n') || 'No thread-workspace removal has run.',
      },
    }),
  },
  events: {
    // Round three item 28: an open thread header shows Land within a second of `jj describe`, instead of on its poll.
    repositoryChanged: event({
      schema: Schema.Struct({
        paths: Schema.Array(Schema.String.check(Schema.isMaxLength(4096))).check(Schema.isMaxLength(2_000)),
      }),
      description:
        'A jj operation changed a repository (a describe, a new revision, a rebase, a land): `paths` are the thread workspaces it holds. Read those threads again.',
    }),
  },
})
