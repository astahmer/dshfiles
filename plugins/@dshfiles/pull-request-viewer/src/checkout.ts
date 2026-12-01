/**
 * "Start thread" on a pull request: a new thread in a workspace of its own, checked out at the pull request's branch.
 *
 * The workspace comes from the version-control provider that claims the project (jj-integration or git-worktrees,
 * through `@dshfiles/vcs-provider-port`), the thread from the session controller with no prompt (nothing is sent to a
 * model), and the link from `@dshfiles/pull-requests`. This plugin keeps no state of its own for it: every piece it
 * creates is owned, listed and removable where it already is (Land › Workspaces, the thread list, the thread's links).
 *
 * All I/O goes through {@link CheckoutPorts}, so the order and the failure paths are tested without a Host.
 */
import { Context, Effect, Layer, Schema } from 'effect'
import { CheckoutModel, type CheckoutPullRequest, type ProjectRemote } from './checkout-model.js'
import type { CheckoutTargetsOutput, PullRequestState, StartThreadInput, StartThreadOutput } from './model.js'

export const checkoutStages = ['pull-request', 'project', 'fetch', 'workspace', 'thread'] as const

export class StartThreadFailed extends Schema.TaggedError<StartThreadFailed>()('StartThreadFailed', {
  stage: Schema.Literals(checkoutStages),
  /** What happened, in a sentence. */
  detail: Schema.String,
  /** What to do next; empty when `detail` already says it. */
  recovery: Schema.String,
}) {
  override get message(): string {
    return [this.detail, this.recovery].filter(part => part.length > 0).join(' ')
  }
}

export interface CheckoutProject {
  readonly projectId: string
  readonly title: string
  readonly path: string
}

export interface CheckoutProvider {
  /** `jj`, `git`: the provider's own name for its system. */
  readonly vcs: string
  /** The path is itself a thread workspace the provider made, not a project. */
  readonly isolated: boolean
  readonly provision: (input: {
    readonly workspaceId: string
    readonly base: string
  }) => Effect.Effect<{ readonly workspaceId: string; readonly isolated: boolean }, string>
}

export type CheckoutPullRequestView = CheckoutPullRequest & { readonly state: PullRequestState }

export class CheckoutPorts extends Context.Service<
  CheckoutPorts,
  {
    readonly pullRequest: (url: string) => Effect.Effect<CheckoutPullRequestView, StartThreadFailed>
    /** Registered projects, thread workspaces left out. */
    readonly projects: Effect.Effect<readonly CheckoutProject[]>
    /** The remotes configured in a project; none for a folder that is not a repository. */
    readonly remotes: (path: string) => Effect.Effect<readonly ProjectRemote[]>
    readonly provider: (path: string) => Effect.Effect<CheckoutProvider | null>
    /** Fetch one branch into `refs/remotes/<remote>/<branch>` (git projects; jj fetches its base itself). */
    readonly fetchBranch: (input: { readonly path: string; readonly remote: string; readonly branch: string }) => Effect.Effect<void, string>
    /** A thread with no prompt in a workspace. */
    readonly createThread: (input: { readonly workspaceId: string; readonly title: string }) => Effect.Effect<{ readonly sessionId: string }, string>
    readonly workspacePath: (workspaceId: string) => Effect.Effect<string | null>
    /** Link the pull request to the thread; false when nothing keeps links. */
    readonly link: (input: { readonly sessionId: string; readonly url: string; readonly cwd: string | null }) => Effect.Effect<boolean>
    /** Keep a line in the thread's prompt; false when the session controller cannot. */
    readonly instruct: (input: { readonly sessionId: string; readonly text: string }) => Effect.Effect<boolean>
  }
>()('@dshfiles/pull-request-viewer/CheckoutPorts') {}

const STATE_NOTE = {
  MERGED: 'This pull request is merged; its branch may already be deleted on GitHub.',
  CLOSED: 'This pull request is closed; its branch may already be deleted on GitHub.',
} satisfies Record<Exclude<PullRequestState, 'OPEN'>, string>

export class PullRequestCheckout extends Context.Service<
  PullRequestCheckout,
  {
    readonly targets: (url: string) => Effect.Effect<CheckoutTargetsOutput, StartThreadFailed>
    readonly start: (input: StartThreadInput) => Effect.Effect<StartThreadOutput, StartThreadFailed>
  }
>()('@dshfiles/pull-request-viewer/PullRequestCheckout') {
  static readonly make = Effect.gen(function* () {
    const ports = yield* CheckoutPorts

    /** One project's target, or null when it has nothing to do with the pull request (or is a thread workspace). */
    const targetOf = (pullRequest: CheckoutPullRequest, project: CheckoutProject) =>
      Effect.gen(function* () {
        const remotes = yield* ports.remotes(project.path)
        const related = [pullRequest.repo, pullRequest.headRepo ?? pullRequest.repo].some(repo => CheckoutModel.remoteFor(remotes, repo) !== null)
        if (!related) return null
        const provider = yield* ports.provider(project.path)
        if (provider?.isolated === true) return null
        const target = CheckoutModel.target({ project, remotes, pullRequest, vcs: provider?.vcs ?? null })
        return target === null ? null : { target, provider }
      })

    const targets = Effect.fn('pull request viewer checkout targets')(function* (url: string) {
      const pullRequest = yield* ports.pullRequest(url)
      const projects = yield* ports.projects
      const found = yield* Effect.forEach(projects, project => targetOf(pullRequest, project), { concurrency: 4 })
      const listed = CheckoutModel.sort(found.flatMap(entry => (entry === null ? [] : [entry.target])))
      yield* Effect.annotateCurrentSpan({ 'pull_request_viewer.projects': projects.length, 'pull_request_viewer.targets': listed.length })
      const fork = pullRequest.headRepo === null ? '' : ` or the fork ${pullRequest.headRepo}`
      const note =
        listed.length === 0
          ? `No registered project has a remote for github.com/${pullRequest.repo}${fork}. Clone it and add the folder as a project (New thread › Choose project), then try again.`
          : pullRequest.state === 'OPEN'
            ? null
            : STATE_NOTE[pullRequest.state]
      return {
        url: pullRequest.url,
        repo: pullRequest.repo,
        number: pullRequest.number,
        headRefName: pullRequest.headRefName,
        headRepo: pullRequest.headRepo,
        state: pullRequest.state,
        targets: listed,
        note,
      } satisfies CheckoutTargetsOutput
    })

    const start = Effect.fn('pull request viewer start thread')(function* (input: StartThreadInput) {
      const pullRequest = yield* ports.pullRequest(input.url)
      const project = (yield* ports.projects).find(candidate => candidate.projectId === input.projectId)
      if (project === undefined)
        return yield* new StartThreadFailed({
          stage: 'project',
          detail: 'That project is no longer registered in DSH.',
          recovery: 'Open Start thread again and choose one of the projects it lists.',
        })
      const found = yield* targetOf(pullRequest, project)
      if (found === null)
        return yield* new StartThreadFailed({
          stage: 'project',
          detail: `${project.title} has no remote for github.com/${pullRequest.headRepo ?? pullRequest.repo}.`,
          recovery: 'Choose a project that is a clone of this repository.',
        })
      const { target, provider } = found
      if (!target.available || target.base === null || target.remote === null || provider === null)
        return yield* new StartThreadFailed({ stage: 'project', detail: target.reason ?? `${project.title} cannot start a workspace.`, recovery: '' })
      const { base, remote } = target
      const branch = pullRequest.headRefName
      yield* Effect.annotateCurrentSpan({ 'vcs.kind': provider.vcs, 'github.repository': pullRequest.repo, 'github.pull_request.number': pullRequest.number })
      if (provider.vcs !== 'jj')
        yield* ports.fetchBranch({ path: project.path, remote, branch }).pipe(
          Effect.mapError(
            detail =>
              new StartThreadFailed({
                stage: 'fetch',
                detail: `Could not fetch ${branch} from ${remote}: ${detail}`,
                recovery: `Check that the branch still exists on GitHub and that \`git fetch ${remote}\` works in ${project.path}, then try again.`,
              }),
          ),
        )
      const provisioned = yield* provider.provision({ workspaceId: project.projectId, base }).pipe(
        Effect.mapError(
          detail =>
            new StartThreadFailed({
              stage: 'workspace',
              detail: `Could not create a workspace from ${base}: ${detail}`,
              recovery:
                provider.vcs === 'jj'
                  ? `Check that ${branch} still exists on GitHub (\`jj git fetch --remote ${remote} --branch '${branch}'\` in ${project.path}), then try again.`
                  : `Check that \`git worktree add\` works in ${project.path}, then try again.`,
            }),
        ),
      )
      if (!provisioned.isolated)
        return yield* new StartThreadFailed({
          stage: 'workspace',
          detail: `${provider.vcs === 'git' ? 'git-worktrees' : 'The version-control plugin'} did not create a workspace of its own for ${project.title}, and the thread would have changed the project checkout instead.`,
          recovery:
            provider.vcs === 'git'
              ? 'Turn on isolation in Settings › Plugins › git-worktrees (isolate), then try again.'
              : 'Check the isolation setting of the version-control plugin for this project, then try again.',
        })
      const path = yield* ports.workspacePath(provisioned.workspaceId)
      const thread = yield* ports.createThread({ workspaceId: provisioned.workspaceId, title: CheckoutModel.title(pullRequest) }).pipe(
        Effect.mapError(
          detail =>
            new StartThreadFailed({
              stage: 'thread',
              detail: `The workspace${path === null ? '' : ` ${path}`} was created from ${base}, but no thread started: ${detail}`,
              recovery: 'Start a thread in it from New thread (choose that workspace), or discard it from Land › Workspaces.',
            }),
        ),
      )
      const [linked, instructed] = yield* Effect.all(
        [
          ports.link({ sessionId: thread.sessionId, url: pullRequest.url, cwd: path }),
          ports.instruct({ sessionId: thread.sessionId, text: CheckoutModel.instruction({ pullRequest, vcs: provider.vcs, remote, base }) }),
        ],
        { concurrency: 'unbounded' },
      )
      yield* Effect.annotateCurrentSpan({ 'pull_request_viewer.linked': linked, 'pull_request_viewer.instructed': instructed })
      return {
        sessionId: thread.sessionId,
        workspaceId: provisioned.workspaceId,
        path,
        vcs: provider.vcs,
        base,
        linked,
        instructed,
      } satisfies StartThreadOutput
    })

    return PullRequestCheckout.of({ targets, start })
  })

  static readonly layer = Layer.effect(PullRequestCheckout, PullRequestCheckout.make)
}
