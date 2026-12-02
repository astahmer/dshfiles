import { execFileSync } from 'node:child_process'
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DshxEffect } from '@dshfiles/dshx/effect'
import { recordSpans } from '@dshfiles/dshx/tracing'
import { Git } from '@dshfiles/git-cli'
import { Jj } from '@dshfiles/jj-cli'
import { layer as nodeChildProcessSpawnerLayer } from '@effect/platform-node/NodeChildProcessSpawner'
import { layer as nodeFileSystemLayer } from '@effect/platform-node/NodeFileSystem'
import { layer as nodePathLayer } from '@effect/platform-node/NodePath'
import { Effect, Layer } from 'effect'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AutoLink } from '../src/auto-link.js'
import { BranchPullRequests } from '../src/branch.js'
import { Gh, ghOperations, ghSpanName } from '../src/gh.js'
import { PullRequestReads } from '../src/reads.js'

/** A stand-in gh that answers every operation from the captured cli/cli fixtures. */
const fakeGh = (dir: string) => `#!/bin/sh
case "$*" in
  *"q=review-requested:@me"*|*"q=involves:@me"*) /bin/cat '${dir}/search.json' ;;
  *"-f owner=cli -f name=cli"*) /bin/cat '${dir}/detail.json' ;;
  *"additions deletions changedFiles mergeable"*) /bin/cat '${dir}/stats.json' ;;
  *"/files?"*) /bin/cat '${dir}/files.json' ;;
  "pr list --head feature-login"*) echo '[{"number":15108,"url":"https://github.com/cli/cli/pull/15108","title":"Default to expiring login tokens","state":"OPEN","isDraft":false}]' ;;
  *) echo "unexpected: $*" >&2; exit 1 ;;
esac
`

let root = ''
let repo = ''
const savedPath = process.env['PATH']
const fixture = (name: string): string => new URL(`./fixtures/${name}`, import.meta.url).pathname

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pull-request-viewer-spans-'))
  const bin = join(root, 'bin')
  await mkdir(bin)
  await writeFile(join(bin, 'gh'), fakeGh(root))
  await chmod(join(bin, 'gh'), 0o755)
  await copyFile(fixture('search-cli.json'), join(root, 'search.json'))
  await copyFile(fixture('stats-cli.json'), join(root, 'stats.json'))
  await copyFile(fixture('detail-cli-15108.json'), join(root, 'detail.json'))
  await copyFile(fixture('files-cli-9000.json'), join(root, 'files.json'))
  // A git checkout on a feature branch: jj finds no repository there, so the lookup falls back to git.
  repo = join(root, 'repo')
  await mkdir(repo)
  execFileSync('git', ['init', '--quiet', '-b', 'feature-login'], { cwd: repo })
  process.env['PATH'] = `${bin}:${savedPath ?? ''}`
})

afterAll(async () => {
  process.env['PATH'] = savedPath
  await rm(root, { recursive: true, force: true })
})

const services = Layer.mergeAll(PullRequestReads.layer, BranchPullRequests.layer).pipe(
  Layer.provide(Layer.mergeAll(Gh.layer, Jj.layer, Git.layer)),
  Layer.provide(nodeChildProcessSpawnerLayer.pipe(Layer.provide(Layer.mergeAll(nodeFileSystemLayer, nodePathLayer)))),
  Layer.provide(Layer.mergeAll(nodeFileSystemLayer, nodePathLayer)),
)

const everyRead = Effect.gen(function* () {
  const reads = yield* PullRequestReads
  const branches = yield* BranchPullRequests
  yield* reads.inbox({ refresh: true })
  yield* reads.stats(['https://github.com/cli/cli/pull/9000'])
  yield* reads.detail({ url: 'https://github.com/cli/cli/pull/15108', refresh: true })
  yield* reads.files({ url: 'https://github.com/cli/cli/pull/9000', refresh: true })
  return yield* branches.find(repo)
})

describe('pull-request-viewer telemetry', () => {
  it('records one gh span per run for every operation, with identities and counts only', async () => {
    using recorder = recordSpans()
    const branch = await Effect.runPromise(everyRead.pipe(Effect.provide(services), Effect.provide(DshxEffect.tracerLayer)))
    expect(branch.pullRequest?.number).toBe(15108)
    for (const operation of ghOperations)
      expect(recorder.span(ghSpanName(operation)).attributes).toMatchObject({ 'dshx.plugin.package': '@dshfiles/pull-request-viewer' })
    expect(recorder.span('pull request viewer gh files').attributes).toMatchObject({
      'github.repository': 'cli/cli',
      'github.pull_request.number': 9000,
      'github.files.page': 1,
    })
    expect(recorder.span('pull request viewer gh search').attributes).toMatchObject({ 'process.exit.code': 0 })
  })

  it('records one span per read around its gh runs', async () => {
    using recorder = recordSpans()
    await Effect.runPromise(everyRead.pipe(Effect.provide(services), Effect.provide(DshxEffect.tracerLayer)))
    expect(recorder.span('pull request viewer inbox').attributes).toMatchObject({ 'github.search.count': 2, 'github.search.limit': 50 })
    expect(recorder.span('pull request viewer stats').attributes).toMatchObject({ 'github.pull_request.count': 1 })
    expect(recorder.span('pull request viewer detail').attributes).toMatchObject({ 'github.repository': 'cli/cli', 'github.pull_request.number': 15108 })
    expect(recorder.span('pull request viewer files').attributes).toMatchObject({ 'github.files.count': 4, 'github.files.truncated': false })
    expect(recorder.span('pull request viewer branch').attributes).toMatchObject({ 'vcs.kind': 'git', 'vcs.branch.found': true })
  })

  it('records one auto-link span per thread check with its decision', async () => {
    using recorder = recordSpans()
    const decision = await Effect.runPromise(
      AutoLink.check(
        {
          enabled: Effect.succeed(true),
          branchPullRequest: () => Effect.succeed('https://github.com/cli/cli/pull/15108'),
          linked: () => Effect.succeed([]),
          link: () => Effect.void,
          remembered: () => Effect.succeed([]),
          remember: () => Effect.void,
        },
        { sessionId: 'session-1', cwd: repo },
      ).pipe(Effect.provide(DshxEffect.tracerLayer)),
    )
    expect(decision).toBe('link')
    expect(recorder.span('pull request viewer auto-link').attributes).toMatchObject({ 'pull_request_viewer.auto_link.decision': 'link' })
  })
})
