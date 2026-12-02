/**
 * The Host side of "Start thread": the workspace registry, each project's remotes, the version-control provider that
 * claims a project, one git fetch, the session controller and `@dshfiles/pull-requests`.
 */
import type {} from '@deepseek-ai/dsh-workspace'
import { HostContext, hostService } from '@dshfiles/dshx/effect'
import { HostApis } from '@dshfiles/dshx/effect/host-apis'
import { Git } from '@dshfiles/git-cli'
import { Jj } from '@dshfiles/jj-cli'
import { pullRequestApi } from '@dshfiles/pull-requests/api'
import { sessionsApi } from '@dshfiles/session-controller/sessions-api'
import { VcsProviderService } from '@dshfiles/vcs-provider-port/effect'
import { Cache, Duration, Effect, Exit, Layer, Option } from 'effect'
import { CheckoutModel, type ProjectRemote } from './checkout-model.js'
import { CheckoutPorts, StartThreadFailed, type CheckoutProject } from './checkout.js'
import { PullRequestReads } from './reads.js'

const INSTRUCTION_KEY = '@dshfiles/pull-request-viewer:pull-request'
const REMOTES_TTL = Duration.minutes(1)
const FETCH_TIMEOUT = Duration.seconds(90)

/** Thread workspaces live at `<repository>-threads/thread-<hex>`: work in progress, not projects to start from. */
const isThreadWorkspace = (path: string): boolean => {
  const parts = path.replace(/\/+$/u, '').split('/')
  const parent = parts.at(-2) ?? ''
  return (parent.length > '-threads'.length && parent.endsWith('-threads')) || /^thread-[0-9a-f]{6}$/u.test(parts.at(-1) ?? '')
}

export const CheckoutPortsLive = Layer.effect(
  CheckoutPorts,
  Effect.gen(function* () {
    const reads = yield* PullRequestReads
    const git = yield* Git
    const jj = yield* Jj
    const vcs = yield* VcsProviderService
    const apis = yield* HostApis
    const sessions = apis.client(sessionsApi)
    const pullRequests = apis.client(pullRequestApi)
    const host = yield* HostContext
    // Looked up per call: the registry is the Host's own, read as it is now.
    const registry = hostService('workspaceRegistry').pipe(Effect.provideService(HostContext, host))

    /** The configured remote URLs, as written (no `insteadOf` rewriting): git's local config, else jj's own list. */
    const readRemotes = (path: string) =>
      Effect.gen(function* () {
        const fromGit = yield* git
          .run({ args: ['config', '--local', '--get-regexp', '^remote\\..*\\.url$'], cwd: path, timeout: Duration.seconds(10) })
          .pipe(Effect.option)
        if (Option.isSome(fromGit) && fromGit.value.exitCode === 0) return CheckoutModel.remotesFromGitConfig(fromGit.value.stdout)
        const fromJj = yield* jj.run({ args: ['--ignore-working-copy', 'git', 'remote', 'list'], cwd: path, timeout: Duration.seconds(10) }).pipe(Effect.option)
        return Option.isSome(fromJj) && fromJj.value.exitCode === 0 ? CheckoutModel.remotesFromJj(fromJj.value.stdout) : []
      })
    const remotesCache = yield* Cache.makeWith((path: string): Effect.Effect<readonly ProjectRemote[]> => readRemotes(path), {
      capacity: 256,
      timeToLive: (exit: Exit.Exit<readonly ProjectRemote[]>) => (Exit.isSuccess(exit) ? REMOTES_TTL : Duration.zero),
    })

    return CheckoutPorts.of({
      pullRequest: url =>
        reads.detail({ url }).pipe(
          Effect.map(detail => ({
            url: detail.url,
            repo: detail.repo,
            number: detail.number,
            title: detail.title,
            headRefName: detail.headRefName,
            baseRefName: detail.baseRefName,
            headRepo: detail.headRepo,
            state: detail.state,
          })),
          Effect.mapError(error => new StartThreadFailed({ stage: 'pull-request', detail: error.message, recovery: '' })),
        ),
      projects: Effect.map(registry, workspaces =>
        workspaces
          .list()
          .filter(workspace => !isThreadWorkspace(workspace.path))
          .map((workspace): CheckoutProject => ({ projectId: workspace.id, title: workspace.title, path: workspace.path })),
      ).pipe(Effect.orElseSucceed((): readonly CheckoutProject[] => [])),
      remotes: path => Cache.get(remotesCache, path),
      provider: path =>
        vcs.resolve({ path }).pipe(
          Effect.map(resolved =>
            Option.match(resolved, {
              onNone: () => null,
              onSome: ({ match, client }) => ({
                vcs: match.vcs,
                isolated: match.isolated,
                provision: (input: { readonly workspaceId: string; readonly base: string }) =>
                  client.provision({ workspaceId: input.workspaceId, isolate: true, base: input.base }).pipe(Effect.mapError(error => error.message)),
              }),
            }),
          ),
        ),
      fetchBranch: input =>
        git
          .exec({
            args: ['fetch', '--no-tags', '--quiet', input.remote, `+refs/heads/${input.branch}:refs/remotes/${input.remote}/${input.branch}`],
            cwd: input.path,
            timeout: FETCH_TIMEOUT,
          })
          .pipe(
            Effect.asVoid,
            Effect.mapError(error => error.message),
          ),
      createThread: input =>
        Effect.flatMap(apis.isServed(sessionsApi), served =>
          served
            ? sessions.create({ projectId: input.workspaceId, title: input.title }).pipe(Effect.mapError(error => error.message))
            : Effect.fail('starting a thread needs the session controller plugin (@dshfiles/session-controller), which this profile does not load'),
        ),
      workspacePath: workspaceId =>
        Effect.map(registry, workspaces => {
          // SAFETY: the id came back from the provider that registered this workspace a moment ago.
          const workspace = workspaces.get(workspaceId as Parameters<typeof workspaces.get>[0])
          return workspace?.path ?? null
        }).pipe(Effect.orElseSucceed(() => null)),
      link: input =>
        Effect.flatMap(apis.isServed(pullRequestApi), served =>
          served
            ? pullRequests
                .link(input.cwd === null ? { sessionId: input.sessionId, url: input.url } : { sessionId: input.sessionId, url: input.url, cwd: input.cwd })
                .pipe(
                  Effect.as(true),
                  Effect.catch(error =>
                    Effect.as(Effect.logWarning('pull-request-viewer: the new thread could not be linked to its pull request', error.message), false),
                  ),
                )
            : Effect.succeed(false),
        ),
      instruct: input =>
        Effect.flatMap(apis.isServed(sessionsApi), served =>
          served
            ? sessions.setInstruction({ sessionId: input.sessionId, key: INSTRUCTION_KEY, text: input.text }).pipe(
                Effect.as(true),
                Effect.catch(error =>
                  Effect.as(Effect.logWarning('pull-request-viewer: the new thread did not get its pull request instruction', error.message), false),
                ),
              )
            : Effect.succeed(false),
        ),
    })
  }),
)
