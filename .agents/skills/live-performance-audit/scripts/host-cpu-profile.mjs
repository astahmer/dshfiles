// Linux-only: verify the Host and the default loopback Node inspector before touching profiling state.
import { execFileSync } from 'node:child_process'
import { readFileSync, readlinkSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { setTimeout as pause } from 'node:timers/promises'

const inspectPort = 9229
const inspectAddress = `127.0.0.1:${inspectPort}`
class Refusal extends Error {}
const requireFact = (condition, message) => {
  if (!condition) throw new Refusal(message)
}
const startTicks = pid => readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1).split(' ')[19]
const rowsAt = (port, established = false) =>
  execFileSync('ss', ['-H', established ? '-tnp' : '-ltnp', ...(established ? ['state', 'established'] : []), `sport = :${port}`], {
    encoding: 'utf8',
    timeout: 2_000,
  })
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(line => ({
      local: line
        .trim()
        .split(/\s+/)
        .find(part => part.endsWith(`:${port}`)),
      pids: [...line.matchAll(/\bpid=(\d+)/g)].map(match => Number(match[1])),
    }))
const exactlyOwned = (rows, pid) => rows.length > 0 && rows.every(row => row.pids.length > 0 && row.pids.every(owner => owner === pid))

function identify(pid, webPort) {
  requireFact(process.platform === 'linux', 'This inspector guard requires Linux /proc, ss and pidfd.')
  requireFact(
    Number.isInteger(pid) && pid > 1 && Number.isInteger(webPort) && webPort > 0 && webPort <= 65535 && webPort !== inspectPort,
    'Supply the verified Host PID and Web port.',
  )
  const start = startTicks(pid)
  requireFact(/^\d+$/.test(start) && /\/node(?:js)?$/.test(readlinkSync(`/proc/${pid}/exe`)), 'The verified Web listener must be a direct Node process.')
  requireFact(exactlyOwned(rowsAt(webPort), pid), 'Web port ownership does not match the requested Node PID.')
  const nativeArgs = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\x00')
  const nodeOptions =
    readFileSync(`/proc/${pid}/environ`, 'utf8')
      .split('\x00')
      .find(value => value.startsWith('NODE_OPTIONS=')) ?? ''
  // A startup config or env file can set the inspector address without any explicit inspector flag.
  const inspectorOption = /--(?:inspect|debug|disable[-_]sigusr1|env[-_]file|experimental[-_](?:default[-_])?config[-_]file)/i
  requireFact(
    !nativeArgs.some(arg => inspectorOption.test(arg)) && !inspectorOption.test(nodeOptions),
    'Inspector options are configured or loaded indirectly; refusing to signal or alter that target.',
  )
  const valid = () => startTicks(pid) === start && exactlyOwned(rowsAt(webPort), pid)
  requireFact(valid(), 'Host PID or Web port changed before attachment.')
  return { start, valid }
}

function enable(pid, start) {
  // Pin the process before comparing its birth tick and signalling; a recycled PID cannot receive this signal.
  const python = `import os,signal,sys
pid=int(sys.argv[1]); fd=os.pidfd_open(pid)
with open(f'/proc/{pid}/stat') as f:
    assert f.read().rsplit(') ',1)[1].split()[19] == sys.argv[2]
signal.pidfd_send_signal(fd, signal.SIGUSR1)
os.close(fd)`
  execFileSync('python3', ['-I', '-c', python, String(pid), start], { timeout: 2_000, stdio: 'ignore' })
}

async function connect(debugUrl) {
  const socket = new WebSocket(debugUrl)
  const pending = new Map()
  let next = 0
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data)
    pending.get(message.id)?.(message)
  })
  try {
    await new Promise((done, fail) => {
      const timer = setTimeout(() => fail(new Refusal('Inspector handshake timed out.')), 2_000)
      socket.addEventListener(
        'open',
        () => {
          clearTimeout(timer)
          done()
        },
        { once: true },
      )
      socket.addEventListener(
        'error',
        () => {
          clearTimeout(timer)
          fail(new Refusal('Inspector handshake failed.'))
        },
        { once: true },
      )
    })
  } catch (error) {
    socket.close()
    throw error
  }
  return {
    close: () => socket.close(),
    async call(method, params = {}, timeout = 2_000) {
      const id = ++next
      return new Promise((done, fail) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          fail(new Refusal('Inspector command timed out.'))
        }, timeout)
        pending.set(id, message => {
          clearTimeout(timer)
          pending.delete(id)
          if (message.error || message.result?.exceptionDetails) fail(new Refusal('Inspector command failed.'))
          else done(message.result)
        })
        try {
          socket.send(JSON.stringify({ id, method, params }))
        } catch {
          clearTimeout(timer)
          pending.delete(id)
          fail(new Refusal('Inspector connection was interrupted.'))
        }
      })
    },
  }
}

export async function profileHost({ pid, webPort, seconds }) {
  requireFact(Number.isInteger(seconds) && seconds > 0 && seconds <= 60, 'Sampling duration must be 1–60 seconds.')
  const { start, valid } = identify(pid, webPort)
  const ownsInspector = () => {
    const rows = rowsAt(inspectPort)
    return rows.length === 1 && exactlyOwned(rows, pid) && rows[0].local === inspectAddress && valid()
  }
  requireFact(rowsAt(inspectPort).length === 0, 'The default inspector port is already occupied; no signal or attach attempted.')
  requireFact(valid(), 'Host changed immediately before enabling the inspector.')
  enable(pid, start)
  let client
  let confirmed = false
  let recording = false
  let result
  try {
    for (let attempt = 0; attempt < 20 && rowsAt(inspectPort).length === 0; attempt++) await pause(100)
    requireFact(ownsInspector(), 'Inspector did not bind on the verified loopback PID; leaving all listeners untouched.')
    const response = await fetch(`http://${inspectAddress}/json/list`, { redirect: 'error', signal: AbortSignal.timeout(2_000) })
    requireFact(response.ok, 'Inspector target list was unavailable.')
    const targets = await response.json()
    requireFact(Array.isArray(targets) && targets.length === 1 && targets[0].type === 'node', 'Inspector target is not a single Node process.')
    const debugUrl = new URL(targets[0].webSocketDebuggerUrl)
    requireFact(
      debugUrl.protocol === 'ws:' &&
        debugUrl.host === inspectAddress &&
        !debugUrl.username &&
        !debugUrl.password &&
        !debugUrl.search &&
        !debugUrl.hash &&
        ownsInspector(),
      'Inspector address or listener identity changed.',
    )
    client = await connect(debugUrl.href)
    const identity = await client.call('Runtime.evaluate', { expression: 'process.pid', returnByValue: true })
    confirmed = identity.result?.value === pid && ownsInspector()
    requireFact(confirmed, 'CDP PID does not match the verified Web process.')
    requireFact(rowsAt(inspectPort, true).length === 1, 'Another inspector client is attached; detaching without profiling or closing it.')
    await client.call('Profiler.enable')
    await client.call('Profiler.setSamplingInterval', { interval: 1000 })
    await client.call('Profiler.start')
    recording = true
    await pause(seconds * 1000)
    const { profile } = await client.call('Profiler.stop', {}, 6_000)
    recording = false
    result = summarizeCpu(profile, seconds)
  } finally {
    try {
      if (confirmed && ownsInspector()) {
        if (recording) await client.call('Profiler.stop', {}, 6_000).catch(() => {})
        requireFact(rowsAt(inspectPort, true).length === 1, 'Another inspector client is attached; only this socket was detached.')
        if (ownsInspector())
          await client.call('Runtime.evaluate', { expression: "setTimeout(() => process.getBuiltinModule('node:inspector').close(), 50); void 0" })
      }
    } finally {
      client?.close()
    }
  }
  for (let attempt = 0; attempt < 20 && ownsInspector(); attempt++) await pause(50)
  requireFact(rowsAt(inspectPort).length === 0, 'Inspector listener release could not be verified; no further action was taken.')
  return result
}

export function summarizeCpu(profile, seconds) {
  const nodes = new Map(profile.nodes.map(node => [node.id, node]))
  const parent = new Map(profile.nodes.flatMap(node => (node.children ?? []).map(child => [child, node.id])))
  const inclusive = new Map()
  let busyUs = 0
  let maxDeltaUs = 0
  let delayedSamples = 0
  for (const [i, sample] of profile.samples.entries()) {
    if (i === 0) continue // includes the attach overhead
    const delta = profile.timeDeltas[i] ?? 0
    maxDeltaUs = Math.max(maxDeltaUs, delta)
    if (delta > 10_000) delayedSamples++
    const frame = nodes.get(sample)?.callFrame
    if (!frame || frame.functionName === '(idle)' || frame.functionName === '(program)') continue
    busyUs += delta
    const seen = new Set()
    for (let id = sample; id !== undefined; id = parent.get(id)) {
      const frame = nodes.get(id)?.callFrame
      const packageName = frame?.url
        .match(/(?:^|\/)(@dshfiles|@deepseek-ai)\/[a-z0-9-]+(?=\/)/g)
        ?.at(-1)
        ?.replace(/^\//, '')
      if (!packageName || seen.has(packageName)) continue
      seen.add(packageName)
      inclusive.set(packageName, (inclusive.get(packageName) ?? 0) + delta)
    }
  }
  return {
    seconds,
    busyMs: Math.round(busyUs / 1_000),
    samples: Math.max(0, profile.samples.length - 1),
    maxDeltaMs: Math.round(maxDeltaUs / 1_000),
    delayedSamples,
    owners: [...inclusive]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 30)
      .map(([name, us]) => ({ name, inclusiveMs: Math.round(us / 1_000) })),
  }
}

async function main() {
  try {
    const { values } = parseArgs({ options: { pid: { type: 'string' }, 'web-port': { type: 'string' }, seconds: { type: 'string', default: '60' } } })
    console.log(JSON.stringify(await profileHost({ pid: Number(values.pid), webPort: Number(values['web-port']), seconds: Number(values.seconds) }), null, 2))
  } catch (error) {
    if (error instanceof Refusal) console.error(error.message)
    else console.error('Unable to verify or sample the Host safely. No raw profile was written. Check Linux ss/pidfd support, PID, and inspector state.')
    process.exitCode = 1
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main()
