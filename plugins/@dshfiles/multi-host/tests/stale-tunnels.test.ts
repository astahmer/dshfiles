import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { createConnection, createServer as createNetServer, type Server as NetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { NodeServices } from '@effect/platform-node'
import { createTestHost, type TestHost } from '@dshfiles/dshx/testing'
import { Cause, ConfigProvider, Exit, Layer, ManagedRuntime, Option, Schema, Scope } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest'
import { SshConnector } from '../src/connectors/ssh.js'
import multiHostHost from '../src/host.js'
import { MultiHostPaths } from '../src/paths.js'
import { PortHolders } from '../src/port-holder.js'
import { Ssh } from '../src/ssh.js'
import { SchemaFields } from '../src/schema.js'
import { TunnelLedger } from '../src/tunnel-ledger.js'
import { spawnerLayer, wireCode } from './fixtures/ssh-runtime.js'

// A tunnel the previous DSH opened must never outlive it, and a pinned loopback origin must name the process holding
// it. Only the ssh executable is faked: a script on PATH that fakes `-L` with a real local TCP proxy. Every tunnel,
// holder and record here is a real process and a real file.

const fixturePath = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-ssh.mjs')
const sshTarget = 'tester@fake-host'
const runtimeId = 'runtime-fixture'
const originalPath = process.env.PATH
const originalHome = process.env.DSH_HOME
const temporary: string[] = []
const children: ChildProcess[] = []
const servers: Array<Server | NetServer> = []
let binDirectory = ''

const scratch = async (prefix: string): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), prefix))
  temporary.push(directory)
  return directory
}

/** The data directory the connector's ledger writes to: one temp DSH home for this file's connect tests. */
const ledgerHome = mkdtempSync(join(tmpdir(), 'multi-host-stale-ledger-'))
temporary.push(ledgerHome)

const tunnelLedgerLayer = TunnelLedger.layer.pipe(
  Layer.provideMerge(PortHolders.layer),
  Layer.provideMerge(MultiHostPaths.layer),
  Layer.provideMerge(NodeServices.layer),
)

const runtime = ManagedRuntime.make(
  Layer.mergeAll(Ssh.layer, FetchHttpClient.layer, tunnelLedgerLayer).pipe(
    Layer.provideMerge(spawnerLayer),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({ DSH_HOME: ledgerHome, HOME: ledgerHome }))),
  ),
)

interface ConnectInput {
  readonly sshTarget: string
  readonly remoteHome: string
  readonly runtimeId: string
  readonly originPort?: number
}

type ConnectOutcome =
  | { readonly ok: true; readonly origin: string; readonly dispose: () => Promise<void> }
  | { readonly ok: false; readonly code: string; readonly message: string }

/** A gateway whose tunnel lives until `dispose` closes its Scope, or the wire code and text it failed with. */
const connect = async (input: ConnectInput): Promise<ConnectOutcome> => {
  const scope = await runtime.runPromise(Scope.make())
  const exit = await runtime.runPromiseExit(Scope.provide(scope)(SshConnector.connect(input)))
  if (Exit.isFailure(exit)) {
    await runtime.runPromise(Scope.close(scope, exit))
    const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause))
    return { ok: false, code: wireCode(error) ?? 'unexpected', message: error instanceof Error ? error.message : 'connect failed' }
  }
  return { ok: true, origin: exit.value.origin, dispose: () => runtime.runPromise(Scope.close(scope, Exit.void)) }
}

const connectOrFail = async (input: ConnectInput): Promise<Extract<ConnectOutcome, { ok: true }>> => {
  const outcome = await connect(input)
  if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.message}`)
  return outcome
}

const connectFailure = async (input: ConnectInput): Promise<{ readonly code: string; readonly message: string }> => {
  const outcome = await connect(input)
  if (!outcome.ok) return { code: outcome.code, message: outcome.message }
  await outcome.dispose()
  return { code: 'no-error', message: '' }
}

const portOf = (server: Pick<NetServer | Server, 'address'>): number => {
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('The fixture server did not bind TCP.')
  return address.port
}

const portIsOpen = (port: number): Promise<boolean> =>
  new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const waitForPort = async (input: { readonly port: number; readonly open: boolean }): Promise<void> => {
  await expect.poll(() => portIsOpen(input.port), { timeout: 10_000 }).toBe(input.open)
}

/** A loopback port nothing listens on right now. */
const freePort = async (): Promise<number> => {
  const probe = createNetServer()
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve))
  const port = portOf(probe)
  await new Promise<void>(resolve => probe.close(() => resolve()))
  return port
}

/** A real `-L` forward process, shaped like the one the connector spawns, bound to `localPort`. */
const startForward = async (input: { readonly localPort: number; readonly remotePort: number }): Promise<number> => {
  const child = spawn(
    process.execPath,
    [fixturePath, '-o', 'BatchMode=yes', '-N', '-L', `127.0.0.1:${input.localPort}:127.0.0.1:${input.remotePort}`, sshTarget],
    { stdio: 'ignore', env: { ...process.env, FAKE_SSH_TUNNEL: 'ready' } },
  )
  children.push(child)
  await waitForPort({ port: input.localPort, open: true })
  return child.pid ?? 0
}

/** A pid that has exited: the owner DSH of a tunnel the previous run left behind. */
const deadPid = async (): Promise<number> => {
  const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' })
  const pid = child.pid ?? 0
  await new Promise<void>(resolve => child.once('exit', () => resolve()))
  return pid
}

const tunnelDirectory = (home: string): string => join(home, 'plugins', 'multi-host', 'tunnels')

/** The record files a previous or current DSH left in the data directory. */
const tunnelFiles = (home: string): Promise<string[]> => readdir(tunnelDirectory(home)).catch((): string[] => [])

const decodeRpcId = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ rpcId: Schema.String }).pipe(SchemaFields.passthrough)))

const tunnelRecordSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  pid: Schema.Number,
  ownerPid: Schema.Number,
  localPort: Schema.Number,
  remotePort: Schema.Number,
  sshTarget: Schema.String,
  runtimeId: Schema.String,
  startedAt: Schema.String,
})

const decodeTunnelRecord = Schema.decodeUnknownSync(Schema.fromJsonString(tunnelRecordSchema))

/** The record of the forward on `localPort`: the file name is the port, so an unreadable pid still has a home. */
const recordPath = (input: { readonly home: string; readonly localPort: number }): string => join(tunnelDirectory(input.home), `${input.localPort}.json`)

/** The record a previous DSH wrote when it opened a tunnel: this is the file contract the sweep reads. */
const writeTunnelRecord = async (input: {
  readonly home: string
  readonly pid: number
  readonly ownerPid: number
  readonly localPort: number
  readonly remotePort: number
}): Promise<void> => {
  await mkdir(tunnelDirectory(input.home), { recursive: true })
  await writeFile(
    recordPath({ home: input.home, localPort: input.localPort }),
    `${JSON.stringify({
      schemaVersion: 1,
      pid: input.pid,
      ownerPid: input.ownerPid,
      localPort: input.localPort,
      remotePort: input.remotePort,
      sshTarget,
      runtimeId,
      startedAt: new Date().toISOString(),
    })}\n`,
  )
}

const startRuntimeFixture = async () => {
  const server = createServer((request, response) => {
    if (request.method === 'GET' && request.url?.startsWith('/?token=')) {
      response.writeHead(303, { location: '/', 'set-cookie': 'dsh-auth-fixture=1; Path=/; HttpOnly' })
      response.end()
      return
    }
    const body: string[] = []
    request.setEncoding('utf8')
    request.on('data', chunk => body.push(chunk))
    request.on('end', () => {
      const rpcId = Option.match(decodeRpcId(body.join('')), { onNone: () => '0', onSome: record => record.rpcId })
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ type: 'server-response', rpcId, result: { ok: true, value: { items: [] } } }))
    })
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return { port: portOf(server), close: () => new Promise<void>(resolve => server.close(() => resolve())) }
}

const remoteHomeWithLaunch = async (port: number): Promise<string> => {
  const home = await scratch('multi-host-stale-remote-home-')
  await mkdir(join(home, 'plugins', 'multi-host'), { recursive: true })
  await writeFile(
    join(home, 'plugins', 'multi-host', 'launch.json'),
    `${JSON.stringify({ schemaVersion: 1, launchUrl: `http://127.0.0.1:${port}/?token=fake-remote-token-123456`, pid: 1 })}\n`,
  )
  return home
}

beforeAll(async () => {
  binDirectory = await scratch('multi-host-stale-bin-')
  await writeFile(join(binDirectory, 'ssh'), `#!/bin/sh\nexec "${process.execPath}" "${fixturePath}" "$@"\n`)
  await chmod(join(binDirectory, 'ssh'), 0o755)
  process.env.PATH = `${binDirectory}:${originalPath ?? ''}`
  process.env.DSH_HOME = ledgerHome
})

afterEach(async () => {
  for (const child of children.splice(0)) child.kill('SIGKILL')
  await rm(tunnelDirectory(ledgerHome), { recursive: true, force: true })
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))))
})

afterAll(async () => {
  await runtime.dispose()
  process.env.PATH = originalPath
  if (originalHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originalHome
  for (const directory of temporary.splice(0)) await rm(directory, { recursive: true, force: true })
})

describe('a pinned loopback origin names what holds it', () => {
  test('a foreign listener on the pinned port fails with the port and the holder, and is left running', async () => {
    const foreign = createNetServer()
    servers.push(foreign)
    await new Promise<void>(resolve => foreign.listen(0, '127.0.0.1', resolve))
    const pinnedPort = portOf(foreign)
    const fixture = await startRuntimeFixture()
    const remoteHome = await remoteHomeWithLaunch(fixture.port)

    const failure = await connectFailure({ sshTarget, remoteHome, runtimeId, originPort: pinnedPort })

    expect(failure.code).toBe('loopback-port-held')
    expect(failure.message).toContain(`127.0.0.1:${pinnedPort}`)
    expect(failure.message).toContain(`pid ${process.pid}`)
    expect(await portIsOpen(pinnedPort)).toBe(true)
  })

  test('a recorded stale forward on the pinned port is stopped and the connect proceeds', async () => {
    const fixture = await startRuntimeFixture()
    const remoteHome = await remoteHomeWithLaunch(fixture.port)
    const pinnedPort = await freePort()
    const stalePid = await startForward({ localPort: pinnedPort, remotePort: fixture.port })
    await writeTunnelRecord({ home: ledgerHome, pid: stalePid, ownerPid: await deadPid(), localPort: pinnedPort, remotePort: fixture.port })

    const gateway = await connectOrFail({ sshTarget, remoteHome, runtimeId, originPort: pinnedPort })

    expect(new URL(gateway.origin).port).toBe(String(pinnedPort))
    await gateway.dispose()
  }, 30_000)
})

describe('a tunnel never outlives the DSH that opened it', () => {
  test('starting the plugin stops a recorded tunnel whose owner DSH is gone, and keeps a live owner’s', async () => {
    const home = await scratch('multi-host-stale-boot-home-')
    const stalePort = await freePort()
    const livePort = await freePort()
    const stalePid = await startForward({ localPort: stalePort, remotePort: 9 })
    const livePid = await startForward({ localPort: livePort, remotePort: 9 })
    await writeTunnelRecord({ home, pid: stalePid, ownerPid: await deadPid(), localPort: stalePort, remotePort: 9 })
    await writeTunnelRecord({ home, pid: livePid, ownerPid: process.pid, localPort: livePort, remotePort: 9 })

    process.env.DSH_HOME = home
    const host: TestHost = await createTestHost()
    try {
      await host.ctx.plugin(LocalSubprocessRuntime)
      await host.mount(multiHostHost, { packageId: '@dshfiles/multi-host', config: {} })
      await expect.poll(() => isAlive(stalePid), { timeout: 10_000 }).toBe(false)
      expect(isAlive(livePid)).toBe(true)
      expect(await tunnelFiles(home)).toEqual([`${livePort}.json`])
    } finally {
      await host.dispose()
    }
  }, 30_000)
})

describe('a live tunnel leaves a record behind', () => {
  test('opening a pinned tunnel writes its pid, local port and runtime, and closing it removes the record', async () => {
    const fixture = await startRuntimeFixture()
    const remoteHome = await remoteHomeWithLaunch(fixture.port)
    const pinnedPort = await freePort()

    const gateway = await connectOrFail({ sshTarget, remoteHome, runtimeId, originPort: pinnedPort })
    const recorded = await tunnelFiles(ledgerHome)
    expect(recorded).toHaveLength(1)
    const record = decodeTunnelRecord(await readFile(join(tunnelDirectory(ledgerHome), recorded[0] ?? ''), 'utf8'))
    expect(record).toMatchObject({ localPort: pinnedPort, runtimeId, ownerPid: process.pid, sshTarget })
    expect(record.pid).toBeGreaterThan(0)

    await gateway.dispose()
    await expect.poll(() => tunnelFiles(ledgerHome)).toEqual([])
  }, 30_000)
})
