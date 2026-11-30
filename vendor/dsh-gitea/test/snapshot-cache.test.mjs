// Added in this checkout (see VENDORED.md): the snapshot cache shares a run in progress and keeps a slow snapshot.
import assert from 'node:assert/strict'
import { test } from 'node:test'

const { buildGitSnapshot, clearSnapshotCache, SNAPSHOT_CACHE_TTL_MS } = await import('../lib/git-local.js')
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
