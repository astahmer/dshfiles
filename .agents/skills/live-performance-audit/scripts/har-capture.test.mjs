import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { createCensus } from './har-capture.mjs'
import { profileHost, summarizeCpu } from './host-cpu-profile.mjs'

const exec = promisify(execFile)
const canary = 'FIXTURE_PRIVATE_CANARY'
const read = '/api/dshx-1234abcf/list'
const deny = '/api/thread/acknowledge'
const browserScript = new URL('./har-capture.mjs', import.meta.url)
const withServer = async (fn, run) => {
  const server = createServer(fn)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    return await run(`http://127.0.0.1:${server.address().port}`)
  } finally {
    server.closeAllConnections()
    await new Promise(done => server.close(done))
  }
}

test('CDP projections drop URLs, headers, caller inputs, and raw frames', () => {
  const origin = 'http://127.0.0.1:1'
  const census = createCensus(origin, new Set([read]))
  const event = (id, endpoint) =>
    census.started(id, {
      type: 'Fetch',
      timestamp: 1,
      request: { url: `${origin}${endpoint}?token=${canary}`, headers: { Authorization: canary }, postData: canary },
      frameId: canary,
    })
  event(canary, read)
  census.response(canary, { status: 200, headers: { 'Set-Cookie': canary }, timing: { sendStart: 2, sendEnd: 3, receiveHeadersStart: 9 } })
  census.data(canary, 42)
  census.ended(canary, 1.025, 48)
  event('2', `/api/files/${canary}`)
  census.countMethods([read, deny])
  const report = census.report('cold', { domNodes: 3, privateTitle: canary, paints: { 'first-paint': canary } })
  assert(!JSON.stringify(report).includes(canary))
  assert.deepEqual(report.api[read].ttfbMs, { n: 1, p50: 6, p95: 6, max: 6 })
  assert.deepEqual(report.forwardedCalls, { [read]: 1 })
  assert.equal(report.api[read].decodedBytes, 42)
  assert.equal(report.requests, 2)
})

test(
  'real Chrome: no persistent HAR, title, payload or private redirect; deny writes and sockets',
  { skip: !process.env.PERF_TEST_CHROME, timeout: 35_000 },
  async () => {
    const folder = mkdtempSync(join(tmpdir(), 'dsh-perf-test-'))
    const count = { reads: 0, batches: 0, mutation: 0, privatePath: 0 }
    const profileNames = () =>
      readdirSync('/dev/shm')
        .filter(name => name.startsWith('dsh-perf-'))
        .sort()
    const before = profileNames()
    try {
      await withServer(
        (req, res) => {
          const path = new URL(req.url, 'http://localhost').pathname
          if (path === '/') {
            res.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': `fixture=${canary}; HttpOnly` })
            return res.end(`<title>${canary}</title><p>${canary}</p><script>
          fetch('${read}', { method:'POST', headers:{'X-Canary':'${canary}'}, body:'${canary}' }).catch(() => {});
          fetch('/api/dshx-batch', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({entries:[{endpoint:'${read.slice(5)}',payload:'${canary}'}]}) }).catch(() => {});
          fetch('/api/dshx-batch', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({entries:[{endpoint:'${read.slice(5)}'},{endpoint:'${deny.slice(5)}'}]}) }).catch(() => {});
          fetch('${deny}', { method:'POST', body:'${canary}' }).catch(() => {});
          fetch('/assets/redirect.js').catch(() => {});
          new WebSocket(location.origin.replace('http:', 'ws:')+'/socket/${canary}');
        </script>`)
          }
          if (path === '/assets/redirect.js') {
            res.writeHead(307, { Location: `/api/threads/${canary}` })
            return res.end()
          }
          if (path === read) count.reads++
          if (path === '/api/dshx-batch') count.batches++
          if (path === deny) count.mutation++
          if (path.includes(canary)) count.privatePath++
          res.end(canary.repeat(100))
        },
        async origin => {
          const outfile = join(folder, 'census.json')
          const argv = [
            browserScript.pathname,
            '--origin',
            origin,
            '--chrome',
            process.env.PERF_TEST_CHROME,
            '--seconds',
            '1',
            '--out',
            outfile,
            '--read-api',
            read,
          ]
          const withLaunch = launch => ({ ...process.env, LAUNCH_URL: launch, TMPDIR: folder, DEBUG: 'pw:api', PWDEBUG: '1' })
          const { stdout, stderr } = await exec(process.execPath, argv, { env: withLaunch(`${origin}/?launch=${canary}`) })
          assert(!stdout.includes(canary) && !stderr.includes(canary))
          assert.deepEqual(readdirSync(folder), ['census.json'])
          assert.equal(statSync(outfile).mode & 0o777, 0o600)
          assert.equal(readFileSync(outfile, 'utf8'), stdout)
          const report = JSON.parse(stdout)
          assert.deepEqual(count, { reads: 1, batches: 1, mutation: 0, privatePath: 0 })
          assert.equal(report.phases[0].forwardedCalls[read], 2)
          assert(report.phases[0].blocked >= 3)
          assert.equal(report.phases[0].blockedSocket, 1)
          assert.equal(report.phases[0].api[read].decodedBytes, 100 * canary.length)
          assert.equal(report.phases[0].domNodes >= 5, true)
          const failed = join(folder, 'failed.json')
          const invalidArgv = argv.map(arg => (arg === outfile ? failed : arg))
          await assert.rejects(exec(process.execPath, invalidArgv, { env: withLaunch(`${origin}/assets/redirect.js?launch=${canary}`) }), error => {
            assert(!error.stdout.includes(canary) && !error.stderr.includes(canary))
            return error.code === 1
          })
          assert(!existsSync(failed))
        },
      )
      assert.deepEqual(profileNames(), before)
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  },
)

const portRows = () => execFileSync('ss', ['-H', '-ltnp', 'sport = :9229'], { encoding: 'utf8' }).trim()
const withNode = async (options, run) => {
  const child = spawn(
    process.execPath,
    [...options, '-e', "const h=require('node:http').createServer((req,res)=>{res.end('fixture')}); h.listen(0,'127.0.0.1',()=>console.log(h.address().port))"],
    { env: { PATH: process.env.PATH }, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  try {
    const lines = createInterface({ input: child.stdout })
    const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(5_000) })
    assert(/^[0-9]+$/.test(line))
    return await run({ pid: child.pid, webPort: Number(line), seconds: 1 })
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close')
      child.kill('SIGTERM') // Only a synthetic process started by this fixture.
      await closed
    }
  }
}

test('CPU summary omits raw frame functions and source paths', () => {
  const result = summarizeCpu(
    {
      nodes: [{ id: 9, callFrame: { functionName: canary, url: `file:///${canary}/@dshfiles/fixture/static.js?token=${canary}` } }],
      samples: [9, 9],
      timeDeltas: [9000, 2000],
    },
    1,
  )
  assert(!JSON.stringify(result).includes(canary))
  assert.deepEqual(result.owners, [{ name: '@dshfiles/fixture', inclusiveMs: 2 }])
})

test(
  'Linux inspector attaches only to the verified fixture and releases its listener',
  { skip: process.platform !== 'linux' || process.env.PERF_TEST_INSPECTOR !== '1', timeout: 25_000 },
  async () => {
    assert.equal(portRows(), '', 'Do not run this fixture while an inspector is open.')
    await withNode([], async target => {
      await assert.rejects(profileHost({ ...target, pid: process.pid }), /Web port ownership/)
      assert.equal(portRows(), '')
      const sample = await profileHost(target)
      assert(sample.samples > 0)
      assert.equal(portRows(), '')
      assert.equal((await fetch(`http://127.0.0.1:${target.webPort}`)).status, 200)
    })
    await withNode(['--inspect-port=0.0.0.0:9229'], async target => {
      await assert.rejects(profileHost(target), /Inspector options are configured/)
      assert.equal(portRows(), '')
    })
    await withNode(['--env-file=/dev/null'], async target => {
      await assert.rejects(profileHost(target), /loaded indirectly/)
      assert.equal(portRows(), '')
    })
    await withNode(['--inspect=127.0.0.1:9229'], async target => {
      assert(portRows().includes(`pid=${target.pid},`))
      await assert.rejects(profileHost(target), /Inspector options are configured/)
      assert(portRows().includes(`pid=${target.pid},`))
      await withNode([], async other => {
        await assert.rejects(profileHost(other), /already occupied/)
        assert(portRows().includes(`pid=${target.pid},`))
      })
    })
    assert.equal(portRows(), '')
  },
)
