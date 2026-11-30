import { createConnection } from 'node:net'
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NodeServices } from '@effect/platform-node'
import { ConfigProvider, Effect, Exit, Layer, ManagedRuntime, Scope } from 'effect'
import { FetchHttpClient, HttpClient } from 'effect/http'
import { afterAll, describe, expect, test } from 'vitest'
import { SshConnector } from '../src/connectors/ssh.js'
import type { JsonValue } from '@dshfiles/dshx/platform'
import { Ssh } from '../src/ssh.js'
import { MultiHostPaths } from '../src/paths.js'
import { PortHolders } from '../src/port-holder.js'
import { TunnelLedger } from '../src/tunnel-ledger.js'
import { exitCode, spawnerLayer } from './fixtures/ssh-runtime.js'

/** The connector records every tunnel it opens, so the live checks write their records to a scratch home. */
const ledgerHome = mkdtempSync(join(tmpdir(), 'multi-host-ssh-live-ledger-'))

const runtime = ManagedRuntime.make(
  Layer.mergeAll(
    Ssh.layer,
    FetchHttpClient.layer,
    TunnelLedger.layer.pipe(Layer.provideMerge(PortHolders.layer), Layer.provideMerge(MultiHostPaths.layer), Layer.provideMerge(NodeServices.layer)),
  ).pipe(Layer.provideMerge(spawnerLayer), Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({ DSH_HOME: ledgerHome, HOME: ledgerHome })))),
)

const runtimeId = 'runtime-fixture'
afterAll(async () => {
  await runtime.dispose()
  await rm(ledgerHome, { recursive: true, force: true })
})

const failureCode = async (effect: Effect.Effect<unknown, unknown, Ssh | HttpClient.HttpClient | Scope.Scope>, signal?: AbortSignal): Promise<string> =>
  exitCode(await runtime.runPromiseExit(Effect.scoped(effect), signal === undefined ? undefined : { signal }))

/** A gateway whose tunnel lives until `dispose` closes its Scope. */
const connect = async (input: { readonly sshTarget: string; readonly remoteHome: string; readonly runtimeId: string }) => {
  const scope = await runtime.runPromise(Scope.make())
  const gateway = await runtime.runPromise(Scope.provide(scope)(SshConnector.connect(input)))
  const inScope = <A, E>(effect: Effect.Effect<A, E>) => runtime.runPromise(Scope.provide(scope)(effect))
  return {
    api: (method: string, payload?: JsonValue) => inScope(gateway.api(method, payload)),
    run: (namespace: string, method: string, args: Record<string, unknown>) => inScope(gateway.run({ namespace, method, args })),
    dispose: () => runtime.runPromise(Scope.close(scope, Exit.void)),
  }
}

const localSshdListening = (): Promise<boolean> =>
  new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port: 22 })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })

// The system OpenSSH client, exactly as the connector runs it.
describe('SSH connector error mapping (real ssh)', () => {
  test('an unresolvable host maps to ssh-host-unresolved', async () => {
    expect(await failureCode(SshConnector.probe({ sshTarget: 'nobody@multi-host-test.invalid' }))).toBe('ssh-host-unresolved')
  })

  test('a refused port maps to ssh-unreachable', async context => {
    if (await localSshdListening()) context.skip()
    expect(await failureCode(SshConnector.probe({ sshTarget: 'nobody@127.0.0.1' }))).toBe('ssh-unreachable')
  })

  test('a shell-shaped target is refused before ssh runs', async () => {
    expect(await failureCode(SshConnector.probe({ sshTarget: 'host; touch /tmp/pwned' }))).toBe('invalid-ssh-target')
  })

  test('a cancelled probe stops ssh', async () => {
    const controller = new AbortController()
    controller.abort()
    expect(await failureCode(SshConnector.probe({ sshTarget: 'nobody@multi-host-test.invalid' }), controller.signal)).toBe('cancelled')
  })
})

// Live checks against a real machine running a DSH with @dshfiles/multi-host:
// MULTI_HOST_SSH_TARGET=raspberrypi@raspberrypi MULTI_HOST_SSH_HOME=/home/raspberrypi/dsh-host-picker/home pnpm test
const sshTarget = process.env.MULTI_HOST_SSH_TARGET
const remoteHome = process.env.MULTI_HOST_SSH_HOME
describe.skipIf(sshTarget === undefined || remoteHome === undefined)('SSH connector against a live host', () => {
  const target = sshTarget ?? ''
  const home = remoteHome ?? ''

  test('discovers the remote DSH home from its launch file', async () => {
    const homes = await runtime.runPromise(SshConnector.discoverHomes({ sshTarget: target }))
    expect(homes).toContainEqual({ path: home, source: 'multi-host' })
  })

  test('a missing launch file maps to runtime-not-running', async () => {
    expect(await failureCode(SshConnector.connect({ sshTarget: target, remoteHome: '/nonexistent/dsh-home', runtimeId }))).toBe('runtime-not-running')
  })

  test('one tunnel serves consecutive calls', async () => {
    const gateway = await connect({ sshTarget: target, remoteHome: home, runtimeId })
    try {
      expect(await gateway.api('identity')).toMatchObject({ protocolVersion: 1 })
      const startedAt = Date.now()
      await gateway.run('session', 'list', { _request: {} })
      expect(Date.now() - startedAt).toBeLessThan(300)
    } finally {
      await gateway.dispose()
    }
  }, 60_000)
})
