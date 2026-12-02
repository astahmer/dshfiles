import { DshxEffect } from '@dshfiles/dshx/effect'
import { recordSpans } from '@dshfiles/dshx/tracing'
import { Effect, Layer } from 'effect'
import { describe, expect, it } from 'vitest'
import { CheckoutModel, type ProjectRemote } from '../src/checkout-model.js'
import {
  CheckoutPorts,
  PullRequestCheckout,
  StartThreadFailed,
  type CheckoutProject,
  type CheckoutProvider,
  type CheckoutPullRequestView,
} from '../src/checkout.js'

const PULL_REQUEST: CheckoutPullRequestView = {
  url: 'https://github.com/cli/cli/pull/15108',
  repo: 'cli/cli',
  number: 15108,
  title: 'Default to expiring login tokens',
  headRefName: 'bagtoad/expiring-login-tokens',
  baseRefName: 'trunk',
  headRepo: null,
  state: 'OPEN',
}

const PROJECTS: readonly CheckoutProject[] = [
  { projectId: 'jj-cli', title: 'cli (jj)', path: '/code/cli' },
  { projectId: 'git-cli', title: 'cli (git)', path: '/code/cli-git' },
  { projectId: 'other', title: 'widget', path: '/code/widget' },
]

const REMOTES = new Map<string, readonly ProjectRemote[]>([
  [
    '/code/cli',
    [
      { name: 'upstream', repo: 'cli/cli' },
      { name: 'origin', repo: 'cli/cli' },
    ],
  ],
  ['/code/cli-git', [{ name: 'origin', repo: 'cli/cli' }]],
  ['/code/widget', [{ name: 'origin', repo: 'acme/widget' }]],
])

interface Script {
  readonly vcs?: Record<string, string | null>
  readonly isolated?: boolean
  readonly provisionFails?: string
  readonly createFails?: string
  readonly fetchFails?: string
  readonly pullRequest?: CheckoutPullRequestView
}

/** Fake ports that log every call in order, so a test reads what Start thread did and in which sequence. */
const fakePorts = (script: Script = {}) => {
  const calls: string[] = []
  const vcs = script.vcs ?? { '/code/cli': 'jj', '/code/cli-git': 'git', '/code/widget': 'git' }
  const provider = (path: string): CheckoutProvider | null => {
    const name = vcs[path]
    if (name === null || name === undefined) return null
    return {
      vcs: name,
      isolated: false,
      provision: input =>
        script.provisionFails === undefined
          ? Effect.sync(() => {
              calls.push(`provision ${input.workspaceId} ${input.base}`)
              return { workspaceId: `${input.workspaceId}-thread`, isolated: script.isolated ?? true }
            })
          : Effect.fail(script.provisionFails),
    }
  }
  const layer = Layer.succeed(
    CheckoutPorts,
    CheckoutPorts.of({
      pullRequest: () => Effect.succeed(script.pullRequest ?? PULL_REQUEST),
      projects: Effect.succeed(PROJECTS),
      remotes: path => Effect.succeed(REMOTES.get(path) ?? []),
      provider: path => Effect.succeed(provider(path)),
      fetchBranch: input =>
        script.fetchFails === undefined
          ? Effect.sync(() => void calls.push(`fetch ${input.path} ${input.remote} ${input.branch}`))
          : Effect.fail(script.fetchFails),
      createThread: input =>
        script.createFails === undefined
          ? Effect.sync(() => {
              calls.push(`create ${input.workspaceId} ${input.title}`)
              return { sessionId: 'session-new' }
            })
          : Effect.fail(script.createFails),
      workspacePath: workspaceId => Effect.succeed(`/code/cli-threads/${workspaceId}`),
      link: input => Effect.sync(() => (calls.push(`link ${input.sessionId} ${input.url} ${input.cwd ?? ''}`), true)),
      instruct: input => Effect.sync(() => (calls.push(`instruct ${input.sessionId} ${input.text.slice(0, 40)}`), true)),
    }),
  )
  const run = <A, E>(effect: Effect.Effect<A, E, PullRequestCheckout>) =>
    Effect.runPromise(effect.pipe(Effect.provide(PullRequestCheckout.layer.pipe(Layer.provide(layer))), Effect.provide(DshxEffect.tracerLayer)))
  return { calls, run }
}

describe('checkout targets', () => {
  it('lists each project with a remote for the repository, with the base its workspace starts from, and leaves the rest out', async () => {
    const { run } = fakePorts()
    const output = await run(PullRequestCheckout.use(checkout => checkout.targets(PULL_REQUEST.url)))
    expect(output.targets.map(target => [target.projectId, target.vcs, target.base, target.available])).toEqual([
      ['git-cli', 'git', 'origin/bagtoad/expiring-login-tokens', true],
      ['jj-cli', 'jj', 'bagtoad/expiring-login-tokens@origin', true],
    ])
    expect(output.note).toBeNull()
  })

  it('keeps a project no plugin makes workspaces for, saying which plugin to turn on', async () => {
    const { run } = fakePorts({ vcs: { '/code/cli': 'jj', '/code/cli-git': null } })
    const output = await run(PullRequestCheckout.use(checkout => checkout.targets(PULL_REQUEST.url)))
    const plain = output.targets.find(target => target.projectId === 'git-cli')
    expect(plain).toMatchObject({ available: false, base: null })
    expect(plain?.reason).toContain('git-worktrees')
    expect(output.targets[0]?.projectId).toBe('jj-cli')
  })

  it('says to add the fork as a remote when the branch lives in a fork no project has', async () => {
    const { run } = fakePorts({ pullRequest: { ...PULL_REQUEST, headRepo: 'bagtoad/cli' } })
    const output = await run(PullRequestCheckout.use(checkout => checkout.targets(PULL_REQUEST.url)))
    expect(output.targets.every(target => !target.available)).toBe(true)
    expect(output.targets[0]?.reason).toContain('git remote add bagtoad https://github.com/bagtoad/cli.git')
  })

  it('names what to clone when no project holds the repository, and warns about a merged pull request', async () => {
    const none = fakePorts({ pullRequest: { ...PULL_REQUEST, repo: 'acme/other', url: 'https://github.com/acme/other/pull/1' } })
    const empty = await none.run(PullRequestCheckout.use(checkout => checkout.targets('https://github.com/acme/other/pull/1')))
    expect(empty.targets).toEqual([])
    expect(empty.note).toContain('No registered project has a remote for github.com/acme/other')
    const merged = fakePorts({ pullRequest: { ...PULL_REQUEST, state: 'MERGED' } })
    expect((await merged.run(PullRequestCheckout.use(checkout => checkout.targets(PULL_REQUEST.url)))).note).toContain('may already be deleted')
  })
})

describe('start thread', () => {
  it('git: fetches the branch, cuts a worktree from it, starts the thread without a prompt, links it and tells its agent how to push', async () => {
    const { calls, run } = fakePorts()
    const output = await run(PullRequestCheckout.use(checkout => checkout.start({ url: PULL_REQUEST.url, projectId: 'git-cli' })))
    expect(output).toEqual({
      sessionId: 'session-new',
      workspaceId: 'git-cli-thread',
      path: '/code/cli-threads/git-cli-thread',
      vcs: 'git',
      base: 'origin/bagtoad/expiring-login-tokens',
      linked: true,
      instructed: true,
    })
    expect(calls.slice(0, 3)).toEqual([
      'fetch /code/cli-git origin bagtoad/expiring-login-tokens',
      'provision git-cli origin/bagtoad/expiring-login-tokens',
      'create git-cli-thread #15108 Default to expiring login tokens',
    ])
    expect(calls.slice(3).sort()).toEqual([
      'instruct session-new This thread works on GitHub pull request',
      'link session-new https://github.com/cli/cli/pull/15108 /code/cli-threads/git-cli-thread',
    ])
  })

  it('jj: starts from the remote bookmark, which jj-integration fetches itself, through origin before upstream', async () => {
    const { calls, run } = fakePorts()
    const output = await run(PullRequestCheckout.use(checkout => checkout.start({ url: PULL_REQUEST.url, projectId: 'jj-cli' })))
    expect(output.base).toBe('bagtoad/expiring-login-tokens@origin')
    expect(calls.some(call => call.startsWith('fetch'))).toBe(false)
    expect(calls[0]).toBe('provision jj-cli bagtoad/expiring-login-tokens@origin')
  })

  it('refuses to start in the project checkout when the provider did not isolate, and starts no thread', async () => {
    const { calls, run } = fakePorts({ isolated: false })
    const failure = await run(PullRequestCheckout.use(checkout => Effect.flip(checkout.start({ url: PULL_REQUEST.url, projectId: 'git-cli' }))))
    expect(failure).toBeInstanceOf(StartThreadFailed)
    expect(failure.stage).toBe('workspace')
    expect(failure.message).toContain('Settings › Plugins › git-worktrees')
    expect(calls.some(call => call.startsWith('create'))).toBe(false)
  })

  it('names the workspace it made and how to use or discard it when the thread does not start', async () => {
    const { run } = fakePorts({ createFails: 'the session controller is not loaded' })
    const failure = await run(PullRequestCheckout.use(checkout => Effect.flip(checkout.start({ url: PULL_REQUEST.url, projectId: 'jj-cli' }))))
    expect(failure.stage).toBe('thread')
    expect(failure.message).toContain('/code/cli-threads/jj-cli-thread')
    expect(failure.message).toContain('Land › Workspaces')
  })

  it('says how to check the branch when the fetch or the workspace fails, and refuses a project that does not hold it', async () => {
    const fetch = fakePorts({ fetchFails: "couldn't find remote ref" })
    const fetchFailure = await fetch.run(PullRequestCheckout.use(checkout => Effect.flip(checkout.start({ url: PULL_REQUEST.url, projectId: 'git-cli' }))))
    expect(fetchFailure).toMatchObject({ stage: 'fetch' })
    expect(fetchFailure.message).toContain('git fetch origin')
    expect(fetch.calls).toEqual([])
    const provision = fakePorts({ provisionFails: 'no such bookmark' })
    const provisionFailure = await provision.run(
      PullRequestCheckout.use(checkout => Effect.flip(checkout.start({ url: PULL_REQUEST.url, projectId: 'jj-cli' }))),
    )
    expect(provisionFailure.message).toContain("jj git fetch --remote origin --branch 'bagtoad/expiring-login-tokens'")
    const unrelated = fakePorts()
    const unrelatedFailure = await unrelated.run(
      PullRequestCheckout.use(checkout => Effect.flip(checkout.start({ url: PULL_REQUEST.url, projectId: 'other' }))),
    )
    expect(unrelatedFailure).toMatchObject({ stage: 'project' })
    expect(unrelated.calls).toEqual([])
  })

  it('records one span for the targets read and one for a start, with the decision attributes', async () => {
    using recorder = recordSpans()
    const { run } = fakePorts()
    await run(
      PullRequestCheckout.use(checkout => Effect.andThen(checkout.targets(PULL_REQUEST.url), checkout.start({ url: PULL_REQUEST.url, projectId: 'jj-cli' }))),
    )
    expect(recorder.span('pull request viewer checkout targets').attributes).toMatchObject({
      'pull_request_viewer.projects': 3,
      'pull_request_viewer.targets': 2,
    })
    expect(recorder.span('pull request viewer start thread').attributes).toMatchObject({
      'vcs.kind': 'jj',
      'github.repository': 'cli/cli',
      'github.pull_request.number': 15108,
      'pull_request_viewer.linked': true,
      'pull_request_viewer.instructed': true,
    })
  })
})

describe('the checkout rules', () => {
  it('reads GitHub remotes in every URL form and ignores other hosts', () => {
    expect(CheckoutModel.githubRepo('git@github.com:cli/cli.git')).toBe('cli/cli')
    expect(CheckoutModel.githubRepo('https://github.com/cli/cli')).toBe('cli/cli')
    expect(CheckoutModel.githubRepo('https://user:token@github.com/cli/cli.git')).toBe('cli/cli')
    expect(CheckoutModel.githubRepo('ssh://git@github.com/cli/cli.git')).toBe('cli/cli')
    expect(CheckoutModel.githubRepo('https://gitlab.com/cli/cli.git')).toBeNull()
    expect(CheckoutModel.remotesFromGitConfig('remote.origin.url git@github.com:cli/cli.git\nremote.fork.url https://github.com/me/cli\n')).toEqual([
      { name: 'origin', repo: 'cli/cli' },
      { name: 'fork', repo: 'me/cli' },
    ])
    expect(CheckoutModel.remotesFromJj('origin git@github.com:cli/cli.git\n')).toEqual([{ name: 'origin', repo: 'cli/cli' }])
  })

  it('refuses branch and remote names that could read as an option, a revset or a path escape', () => {
    expect(CheckoutModel.validBranch('bagtoad/expiring-login-tokens')).toBe(true)
    for (const name of ['-rf', '../x', 'a..b', 'a b', 'x/', 'x()', 'a//b']) expect(CheckoutModel.validBranch(name)).toBe(false)
    expect(CheckoutModel.remoteFor([{ name: '-x', repo: 'cli/cli' }], 'cli/cli')).toBeNull()
  })

  it('tells a jj thread to track and push the bookmark, and a git thread to push HEAD to the branch', () => {
    const jj = CheckoutModel.instruction({ pullRequest: PULL_REQUEST, vcs: 'jj', remote: 'origin', base: 'bagtoad/expiring-login-tokens@origin' })
    expect(jj).toContain('jj git push --remote origin --bookmark bagtoad/expiring-login-tokens')
    expect(jj).toContain('Push only when the user asks.')
    expect(jj).toContain('Do not land or integrate this workspace into the main branch')
    const git = CheckoutModel.instruction({ pullRequest: PULL_REQUEST, vcs: 'git', remote: 'origin', base: 'origin/bagtoad/expiring-login-tokens' })
    expect(git).toContain('git push origin HEAD:bagtoad/expiring-login-tokens')
  })
})
