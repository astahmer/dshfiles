// Added in this checkout (see VENDORED.md): the snapshot cache shares a run in progress and keeps a slow snapshot.
import assert from 'node:assert/strict'
import { test } from 'node:test'

const { buildGitSnapshot, clearSnapshotCache, clearGitDirCache, isGitDirCached, SNAPSHOT_CACHE_TTL_MS } = await import('../lib/git-local.js')
const sleep = ms => new Promise(r => setTimeout(r, ms))
const fakeGit = (delayMs, counter) => async (_bin, args) => {
  counter.calls += 1
  if (args[0] === 'status') counter.status += 1
  await sleep(delayMs)
  const out =
    {
      'rev-parse': args.includes('--show-toplevel') ? '/repo\n' : args.includes('--abbrev-ref') ? 'main\n' : 'abc123\n',
      status: '',
      log: 'abc123 msg\n',
      remote: 'http://h/o/r.git\n',
      'rev-list': '0\t0\n',
    }[args[0]] ?? ''
  return { stdout: out, stderr: '' }
}
test('concurrent polls of one directory share a single snapshot run', async () => {
  clearSnapshotCache()
  const c = { calls: 0, status: 0 }
  const execFile = fakeGit(60, c)
  const snaps = await Promise.all(Array.from({ length: 8 }, () => buildGitSnapshot({ repoDir: '/repo', execFile, maxAgeMs: SNAPSHOT_CACHE_TTL_MS })))
  assert.equal(c.status, 1)
  assert.ok(snaps.every(s => s.ok && s.branch === 'main'))
})
test('a slow snapshot stays cached longer than the base window, counted from when it finished', async () => {
  clearSnapshotCache()
  const c = { calls: 0, status: 0 }
  const execFile = fakeGit(700, c) // ~1.4 s per snapshot (two rounds) -> ttl ~7 s
  await buildGitSnapshot({ repoDir: '/slow', execFile, maxAgeMs: 300 })
  await sleep(600) // past the 300 ms base window
  await buildGitSnapshot({ repoDir: '/slow', execFile, maxAgeMs: 300 })
  assert.equal(c.status, 1)
})
test('a fast snapshot still expires on the base window, and refresh bypasses the cache', async () => {
  clearSnapshotCache()
  const c = { calls: 0, status: 0 }
  const execFile = fakeGit(1, c)
  await buildGitSnapshot({ repoDir: '/fast', execFile, maxAgeMs: 100 })
  await buildGitSnapshot({ repoDir: '/fast', execFile, maxAgeMs: 100 })
  assert.equal(c.status, 1)
  await sleep(160)
  await buildGitSnapshot({ repoDir: '/fast', execFile, maxAgeMs: 100 })
  assert.equal(c.status, 2)
  await buildGitSnapshot({ repoDir: '/fast', execFile, maxAgeMs: 0 })
  assert.equal(c.status, 3)
})

test('a run retired by a clear neither stores its result nor is joined by a later poll', async () => {
  clearSnapshotCache()
  const counter = { status: 0 }
  let releaseFirst
  const firstStatus = new Promise(resolve => {
    releaseFirst = resolve
  })
  // Each fake git labels its snapshot through `git log`, and the first one holds its `git status` until released.
  const labelledGit = (label, gate) => async (_bin, args) => {
    if (args[0] === 'status') {
      counter.status += 1
      if (gate !== undefined) await gate
    }
    const out =
      {
        'rev-parse': args.includes('--show-toplevel') ? '/repo\n' : args.includes('--abbrev-ref') ? 'main\n' : 'abc123\n',
        status: '',
        log: `${label}\n`,
        remote: 'http://h/o/r.git\n',
        'rev-list': '0\t0\n',
      }[args[0]] ?? ''
    return { stdout: out, stderr: '' }
  }
  const dir = '/retired'
  const first = buildGitSnapshot({ repoDir: dir, execFile: labelledGit('before', firstStatus), maxAgeMs: SNAPSHOT_CACHE_TTL_MS })
  await sleep(20)
  // What the Refresh route and every write (commit, push, rebase) do: clear, then read fresh.
  clearSnapshotCache(dir)
  const refreshed = await buildGitSnapshot({ repoDir: dir, execFile: labelledGit('after'), maxAgeMs: 0 })
  assert.equal(refreshed.graph, 'after')
  releaseFirst()
  assert.equal((await first).graph, 'before')
  const next = await buildGitSnapshot({ repoDir: dir, execFile: labelledGit('after'), maxAgeMs: SNAPSHOT_CACHE_TTL_MS })
  assert.equal(next.graph, 'after')
  assert.equal(counter.status, 3)
})
test('repeated chip polls ask git once whether a directory is a repository, and share the probe in progress', async () => {
  clearGitDirCache()
  const c = { calls: 0, status: 0 }
  const execFile = fakeGit(30, c)
  const answers = await Promise.all(Array.from({ length: 6 }, () => isGitDirCached('/repo', execFile)))
  assert.ok(answers.every(Boolean))
  assert.equal(await isGitDirCached('/repo', execFile), true)
  assert.equal(c.calls, 1)
  const failing = { calls: 0 }
  const notRepo = async () => {
    failing.calls += 1
    throw new Error('fatal: not a git repository')
  }
  assert.equal(await isGitDirCached('/plain', notRepo), false)
  assert.equal(await isGitDirCached('/plain', notRepo), false)
  assert.equal(failing.calls, 1)
  clearGitDirCache()
  assert.equal(await isGitDirCached('/plain', notRepo), false)
  assert.equal(failing.calls, 2)
})
test('a second snapshot of one directory does not ask git again for the worktree root or the origin URL', async () => {
  clearSnapshotCache()
  const seen = []
  const base = fakeGit(0, { calls: 0, status: 0 })
  const execFile = async (bin, args) => {
    seen.push(args.join(' '))
    return base(bin, args)
  }
  await buildGitSnapshot({ repoDir: '/stable', execFile, maxAgeMs: 0 })
  const first = seen.length
  const snap = await buildGitSnapshot({ repoDir: '/stable', execFile, maxAgeMs: 0 })
  assert.equal(seen.length - first, first - 2)
  assert.equal(seen.filter(a => a === 'rev-parse --show-toplevel').length, 1)
  assert.equal(seen.filter(a => a === 'remote get-url origin').length, 1)
  assert.equal(snap.worktree, '/repo')
  clearSnapshotCache('/stable')
  await buildGitSnapshot({ repoDir: '/stable', execFile, maxAgeMs: 0 })
  assert.equal(seen.filter(a => a === 'rev-parse --show-toplevel').length, 2)
})
