import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DshxEffect } from '@dshfiles/dshx/effect'
import { recordSpans } from '@dshfiles/dshx/tracing'
import { layer as nodeChildProcessSpawnerLayer } from '@effect/platform-node/NodeChildProcessSpawner'
import { layer as nodeFileSystemLayer } from '@effect/platform-node/NodeFileSystem'
import { layer as nodePathLayer } from '@effect/platform-node/NodePath'
import { Effect, Layer } from 'effect'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Gh, GhFailed } from '../src/gh.js'
import { PullRequestReads } from '../src/reads.js'

/**
 * A stand-in `gh` on PATH. It logs every argv, answers from captured cli/cli fixtures, and its `mode` file makes the
 * involvement search fail (`partial`), every search answer as signed out (`signed-out`), or the review search answer
 * with the first two rows only (default).
 */
const fakeGh = (dir: string) => `#!/bin/sh
echo "$*" >> '${dir}/calls'
mode=$(/bin/cat '${dir}/mode' 2>/dev/null)
case "$*" in
  *"q=review-requested:@me"*)
    if [ "$mode" = "signed-out" ]; then echo "To get started with GitHub CLI, please run:  gh auth login" >&2; exit 4; fi
    /bin/cat '${dir}/review.json'; exit 0 ;;
  *"q=involves:@me"*)
    if [ "$mode" = "signed-out" ]; then echo "To get started with GitHub CLI, please run:  gh auth login" >&2; exit 4; fi
    if [ "$mode" = "partial" ]; then echo "gh: HTTP 502: Bad Gateway (https://api.github.com/graphql)" >&2; exit 1; fi
    /bin/cat '${dir}/search.json'; exit 0 ;;
  *"-f owner=cli -f name=cli"*) /bin/cat '${dir}/detail.json'; exit 0 ;;
  *"pulls/9000/files"*"page=1"*) /bin/cat '${dir}/files.json'; exit 0 ;;
esac
echo "unexpected: $*" >&2
exit 1
`

let root = ''
const savedPath = process.env['PATH']
const fixture = (name: string): string => new URL(`./fixtures/${name}`, import.meta.url).pathname

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pull-request-viewer-gh-'))
  const bin = join(root, 'bin')
  await mkdir(bin)
  await writeFile(join(bin, 'gh'), fakeGh(root))
  await chmod(join(bin, 'gh'), 0o755)
  await copyFile(fixture('search-cli.json'), join(root, 'search.json'))
  await copyFile(fixture('detail-cli-15108.json'), join(root, 'detail.json'))
  await copyFile(fixture('files-cli-9000.json'), join(root, 'files.json'))
  await copyFile(fixture('review-cli.json'), join(root, 'review.json'))
  process.env['PATH'] = `${bin}:${savedPath ?? ''}`
})

afterAll(async () => {
  process.env['PATH'] = savedPath
  await rm(root, { recursive: true, force: true })
})

beforeEach(async () => {
  await writeFile(join(root, 'calls'), '')
  await writeFile(join(root, 'mode'), 'normal')
})

const calls = async (): Promise<readonly string[]> => (await readFile(join(root, 'calls'), 'utf8')).split('\n').filter(line => line.length > 0)
const setMode = (mode: string) => writeFile(join(root, 'mode'), mode)

const platform = nodeChildProcessSpawnerLayer.pipe(Layer.provide(Layer.mergeAll(nodeFileSystemLayer, nodePathLayer)))
const run = <A, E>(effect: Effect.Effect<A, E, PullRequestReads>) =>
  Effect.runPromise(effect.pipe(Effect.provide(PullRequestReads.layer.pipe(Layer.provide(Gh.layer), Layer.provide(platform)))))

describe('the inbox', () => {
  it('merges both searches by URL, marks the review-requested rows, and runs them as two gh calls', async () => {
    const inbox = await run(PullRequestReads.use(reads => reads.inbox({})))
    expect(inbox.viewer).toBe('octocat')
    expect(inbox.items.length).toBe(8)
    expect(inbox.items.filter(item => item.reviewRequested).length).toBe(2)
    expect(inbox.failures).toEqual([])
    const argv = await calls()
    expect(argv).toHaveLength(2)
    expect(argv.some(line => line.includes('q=involves:@me is:pr archived:false is:open sort:updated-desc'))).toBe(true)
    expect(argv.some(line => line.includes('q=review-requested:@me is:pr archived:false is:open sort:updated-desc'))).toBe(true)
  })

  it('answers the same list from its short cache, and reads GitHub again on refresh', async () => {
    await run(
      PullRequestReads.use(reads =>
        Effect.gen(function* () {
          yield* reads.inbox({ state: 'open' })
          yield* reads.inbox({})
          expect(yield* Effect.promise(calls)).toHaveLength(2)
          yield* reads.inbox({ refresh: true })
        }),
      ),
    )
    expect(await calls()).toHaveLength(4)
  })

  it('keeps the rows of the search that answered and names the one that failed', async () => {
    await setMode('partial')
    const inbox = await run(PullRequestReads.use(reads => reads.inbox({ query: 'flag' })))
    expect(inbox.items.length).toBe(2)
    expect(inbox.failures).toHaveLength(1)
    expect(inbox.failures[0]).toContain('GitHub did not answer in time')
  })

  it('says how to sign in when gh is signed out, instead of failing', async () => {
    await setMode('signed-out')
    const inbox = await run(PullRequestReads.use(reads => reads.inbox({ query: 'signed out' })))
    expect(inbox.items).toEqual([])
    expect(inbox.unavailable?.reason).toBe('signed-out')
    expect(inbox.unavailable?.message).toContain('gh auth login')
  })
})

describe('one pull request', () => {
  it('reads the detail and assembles the changed files into one diff', async () => {
    const { detail, files } = await run(
      PullRequestReads.use(reads =>
        Effect.all({
          detail: reads.detail({ url: 'https://github.com/cli/cli/pull/15108' }),
          files: reads.files({ url: 'https://github.com/cli/cli/pull/9000' }),
        }),
      ),
    )
    expect(detail.title).toBe('Default to expiring login tokens')
    expect(detail.checkList.length).toBeGreaterThan(0)
    expect(files.files.map(file => file.path)).toContain('pkg/cmdutil/auth_check.go')
    expect(files.patch).toContain('diff --git a/pkg/cmdutil/auth_check.go b/pkg/cmdutil/auth_check.go')
    expect(files.truncated).toBe(false)
  })

  it('refuses a URL that is not a github.com pull request without running gh', async () => {
    const failure = await run(PullRequestReads.use(reads => Effect.flip(reads.detail({ url: 'https://example.com/a/b/pull/1' }))))
    expect(failure).toBeInstanceOf(GhFailed)
    expect(failure.reason).toBe('not-found')
    expect(await calls()).toEqual([])
  })
})

describe('telemetry', () => {
  it('records one gh span per run, named for its operation, with identities only', async () => {
    using recorder = recordSpans()
    await Effect.runPromise(
      PullRequestReads.use(reads => reads.detail({ url: 'https://github.com/cli/cli/pull/15108', refresh: true })).pipe(
        Effect.provide(PullRequestReads.layer.pipe(Layer.provide(Gh.layer), Layer.provide(platform))),
        Effect.provide(DshxEffect.tracerLayer),
      ),
    )
    expect(recorder.span('pull request viewer gh detail').attributes).toMatchObject({
      'dshx.plugin.package': '@dshfiles/pull-request-viewer',
      'github.repository': 'cli/cli',
      'github.pull_request.number': 15108,
      'process.exit.code': 0,
    })
    expect(recorder.span('pull request viewer detail').status.code).toBe('unset')
  })
})
