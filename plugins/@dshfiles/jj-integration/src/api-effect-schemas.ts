import { Schema } from 'effect'
import { managedThreadWorkspaceName } from './thread-workspace-name.js'

/**
 * Effect Schema contracts for the jj-integration API. `strictStandardSchema` in `api.ts` publishes closed objects
 * and excess-property rejection.
 */

const countSchema = Schema.Number.check(Schema.isFinite(), Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))
const boundedString = (maxLength: number) => Schema.String.check(Schema.isMaxLength(maxLength))
const nonEmptyString = Schema.String.check(Schema.isMinLength(1))
const nonEmptyBoundedString = (maxLength: number) => Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(maxLength))

export const threadWorkspaceNameEffect = Schema.String.check(Schema.isPattern(managedThreadWorkspaceName))

export const integrationProgressSchema = Schema.Struct({
  phase: Schema.Literals(['queued', 'validating', 'rebasing']),
  updatedAt: countSchema,
})

export const destinationSchema = Schema.Struct({
  vcs: Schema.Literals(['jj', 'git', 'none']),
  isolated: Schema.Boolean,
  projectWorkspaceId: Schema.NullOr(Schema.String),
  bookmark: Schema.NullOr(Schema.String),
  bookmarks: Schema.Array(Schema.String),
  isolateByDefault: Schema.Boolean,
  ownedByAnotherSession: Schema.optionalKey(Schema.Boolean),
  /** The project's main branch, which a new thread workspace starts from; absent outside a repository or from an older Host. */
  targetBookmark: Schema.optionalKey(Schema.String),
  /**
   * Fetched remote bookmarks a new thread workspace can start from (jj `main@origin`, git `origin/main`), the main
   * branch first. Provisioning from one fetches it first. Absent from an older Host.
   */
  remoteBookmarks: Schema.optionalKey(Schema.Array(Schema.String)),
})

export const projectBookmarkSourceSchema = Schema.Literals(['project', 'file', 'detected', 'global'])

/**
 * A bookmark name a person or agent may choose as a project's main branch: one token jj and git both accept, so it
 * never reads as an option or a revset. `RepositoryBookmarks.usableName` applies the same rule to names read from files.
 */
export const projectBookmarkNameSchema = Schema.String.check(Schema.isPattern(/^(?![-/])(?!.*\.\.)[^\s"'`\\]{1,200}$/u))

export const setProjectBookmarkInputSchema = Schema.Struct({
  path: nonEmptyString,
  /** The bookmark to use from now on, or null to let dsh.project.json, origin’s default branch or the global setting decide again. */
  bookmark: Schema.NullOr(projectBookmarkNameSchema),
})

const fullCommitIdSchema = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40,64}$/u))

export const bookmarkConflictInputSchema = Schema.Struct({
  path: nonEmptyString,
  /** The bookmark to read; omitted, the project's main branch. */
  bookmark: Schema.optionalKey(projectBookmarkNameSchema),
})

export const bookmarkConflictOutputSchema = Schema.Struct({
  bookmark: nonEmptyString,
  /** Every revision the bookmark points at while conflicted; empty when it points at one. */
  targets: Schema.Array(Schema.Struct({ commitId: fullCommitIdSchema, summary: Schema.String })),
})

export const resolveBookmarkConflictInputSchema = Schema.Struct({
  path: nonEmptyString,
  bookmark: projectBookmarkNameSchema,
  /** One of the full commit ids `bookmarkConflict` returned. */
  commitId: fullCommitIdSchema,
  /** Explicit opt-in: moving the bookmark drops its other revisions from it. */
  confirm: Schema.Literal(true),
})

export const resolveBookmarkConflictOutputSchema = Schema.Struct({ bookmark: nonEmptyString, commitId: fullCommitIdSchema })

export const projectBookmarkOutputSchema = Schema.Struct({
  repositoryRoot: nonEmptyString,
  bookmark: nonEmptyString,
  source: projectBookmarkSourceSchema,
  override: Schema.NullOr(Schema.String),
  declared: Schema.NullOr(Schema.String),
  detected: Schema.NullOr(Schema.String),
  fallback: Schema.String,
  /** Local bookmarks of the repository, to choose from. */
  bookmarks: Schema.Array(Schema.String),
})

export const isolatedWorkspaceSchema = Schema.Struct({
  name: nonEmptyString,
  path: nonEmptyString,
  created: Schema.Boolean,
})

export const cleanupKindSchema = Schema.Literals(['empty', 'integrated', 'merged', 'stale', 'secondary', 'untracked'])

export const cleanupTargetSchema = Schema.Struct({
  repoRoot: nonEmptyString,
  name: nonEmptyString,
  kind: cleanupKindSchema,
})

export const workspaceSyncSchema = Schema.Struct({
  state: Schema.Literals(['queued', 'running', 'done', 'failed']),
  workspace: Schema.String,
  bookmark: Schema.String,
  status: Schema.NullOr(Schema.Literals(['up-to-date', 'synced', 'would-sync', 'refused', 'conflicted', 'build-failed'])),
  pluginsRebuilt: Schema.Array(Schema.String),
  hotPlugins: Schema.Array(Schema.String),
  restartNeeded: Schema.Boolean,
  conflicts: Schema.Array(Schema.String),
  message: Schema.NullOr(Schema.String),
  finishedAt: Schema.NullOr(Schema.String),
})

export const registeredProjectSchema = Schema.Struct({ workspaceId: Schema.String, title: Schema.String, path: Schema.String })

export const projectsOutputSchema = Schema.Struct({
  projects: Schema.Array(registeredProjectSchema),
  workspaces: Schema.optionalKey(Schema.Array(registeredProjectSchema)),
})

export const reviewHistoryOutputSchema = Schema.Struct({
  repoRoot: nonEmptyString,
  name: threadWorkspaceNameEffect,
  integrations: Schema.Array(
    Schema.Struct({
      at: countSchema,
      tipChangeId: Schema.optionalKey(nonEmptyBoundedString(128)),
      baseChangeId: Schema.optionalKey(nonEmptyBoundedString(128)),
      sessionId: Schema.optionalKey(nonEmptyBoundedString(128)),
    }),
  ),
})

export const provisionInputSchema = Schema.Struct({
  workspaceId: nonEmptyString,
  isolate: Schema.optionalKey(Schema.Boolean),
  base: Schema.optionalKey(nonEmptyBoundedString(256)),
  name: Schema.optionalKey(threadWorkspaceNameEffect),
})

export const provisionOutputSchema = Schema.Struct({
  workspaceId: Schema.String,
  isolated: Schema.Boolean,
  destination: Schema.optionalKey(destinationSchema),
})

export const classifyWorkspacesInputSchema = Schema.Struct({
  workspaceIds: Schema.Array(nonEmptyBoundedString(256)).check(Schema.isMaxLength(256)),
})

export const classifyWorkspacesOutputSchema = Schema.Struct({
  jjWorkspaceIds: Schema.Array(nonEmptyBoundedString(256)).check(Schema.isMaxLength(256)),
})

export const ownWorkspaceForInputSchema = Schema.Struct({ workspaceId: nonEmptyString })

export const ownWorkspaceForOutputSchema = Schema.Struct({ workspaceId: Schema.String, branched: Schema.Boolean })

export const destinationInputSchema = Schema.Struct({
  workspaceId: nonEmptyString,
  sessionId: Schema.optionalKey(nonEmptyString),
})

export const pathInputSchema = Schema.Struct({ path: nonEmptyString })

export const queueLandInputSchema = Schema.Struct({ path: nonEmptyString, sessionId: Schema.optionalKey(Schema.String) })

export const revisionGraphOutputSchema = Schema.Struct({ graph: boundedString(16_000) })

export const cancelQueuedLandOutputSchema = Schema.Struct({ status: Schema.Literals(['cancelled', 'not-queued', 'integrating']) })

export const integrationProgressOutputSchema = Schema.Struct({ progress: Schema.NullOr(integrationProgressSchema) })

export const startedOutputSchema = Schema.Struct({ started: Schema.Boolean })

export const queuedAtOutputSchema = Schema.Struct({ queuedAt: countSchema })

export const noFolderOutputSchema = Schema.Struct({ workspaceId: Schema.String })

export const workspaceSyncOutputSchema = Schema.Struct({ sync: Schema.NullOr(workspaceSyncSchema) })

export const emptyInputSchema = Schema.Struct({})

/** The durable task a trusted setup action runs in a fresh thread workspace, as the composer card shows it. */
/** The queue mints task ids as the sha256 of session, idempotency key: 64 lowercase hex characters. */
const durableTaskIdSchema = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u))

export const workspaceSetupTaskSchema = Schema.Struct({
  id: durableTaskIdSchema,
  actionId: nonEmptyString,
  label: boundedString(80),
  status: Schema.Literals(['queued', 'running', 'cancel-requested', 'succeeded', 'failed', 'cancelled', 'timed-out', 'unknown', 'blocked']),
  phase: Schema.Literals(['queued', 'resolving', 'starting', 'recording', 'reconciling']),
})

export const workspaceSetupSchema = Schema.Struct({
  /** Actions selected for this workspace: the checkout's trusted root spans both it and the checkout. */
  tasks: Schema.Array(workspaceSetupTaskSchema).check(Schema.isMaxLength(32)),
  /** A selected action asked the first turn to wait for it. */
  awaitsFirstTurn: Schema.Boolean,
  /** Whether this Session works in a thread workspace at all; anywhere else nothing runs. */
  applies: Schema.Boolean,
})

export const workspaceSetupInputSchema = Schema.Struct({ sessionId: nonEmptyString, path: nonEmptyString })

export const cancelWorkspaceSetupInputSchema = Schema.Struct({ sessionId: nonEmptyString, taskId: nonEmptyString })
