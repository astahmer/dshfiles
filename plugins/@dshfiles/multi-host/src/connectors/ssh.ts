import { Effect, Exit } from 'effect'
import { LoopbackPortHeld, RuntimeNotRunning } from '../errors.js'
import { RuntimeLaunchFile } from '../launch-file.js'
import { PortHolders } from '../port-holder.js'
import { Ssh, shellQuote } from '../ssh.js'
import { TunnelLedger } from '../tunnel-ledger.js'
import { connectGateway } from './gateway.js'
import { Loopback } from './loopback.js'

const remoteLaunch = Effect.fnUntraced(function* (input: { readonly sshTarget: string; readonly remoteHome: string }) {
  const ssh = yield* Ssh
  const [launchFile, webUrlFile] = RuntimeLaunchFile.launchFilePaths(input.remoteHome)
  const content = yield* ssh.exec({
    sshTarget: input.sshTarget,
    command: `cat -- ${shellQuote(launchFile)} 2>/dev/null || cat -- ${shellQuote(webUrlFile)} 2>/dev/null || true`,
  })
  const launch = RuntimeLaunchFile.parseRuntimeLaunch(content)
  if (launch === undefined) return yield* new RuntimeNotRunning({ reason: 'no-launch-file' })
  return launch
})

/** The pinned origin once it is free; a recorded stale forward of ours is stopped first, any other holder is named. */
const reserveOrigin = Effect.fnUntraced(function* (input: { readonly originPort: number | undefined }) {
  const requested = input.originPort
  if (requested === undefined) return yield* Loopback.reserve()
  return yield* Loopback.reserve(requested).pipe(Effect.catchTag('LoopbackUnavailable', () => reclaimOrigin({ port: requested })))
})

const reclaimOrigin = Effect.fnUntraced(function* (input: { readonly port: number }) {
  const ledger = yield* TunnelLedger
  if (yield* ledger.reclaim({ port: input.port })) {
    // A stopped forward lets go of its listener a moment after SIGTERM.
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const reserved = yield* Effect.exit(Loopback.reserve(input.port))
      if (Exit.isSuccess(reserved)) return reserved.value
      yield* Effect.sleep('100 millis')
    }
    return yield* Loopback.reserve(input.port)
  }
  const holders = yield* PortHolders
  const holder = yield* holders.describe({ port: input.port })
  return yield* new LoopbackPortHeld(holder === undefined ? { port: input.port } : { port: input.port, holder: `${holder.command} (pid ${holder.pid})` })
})

/** The remote launch file, a loopback `-L` forward to its port, then the authenticated gateway through that forward. */
const connect = Effect.fnUntraced(function* (input: {
  readonly sshTarget: string
  readonly remoteHome: string
  readonly runtimeId: string
  readonly originPort?: number | undefined
}) {
  const ssh = yield* Ssh
  const ledger = yield* TunnelLedger
  const holders = yield* PortHolders
  const launch = yield* remoteLaunch(input)
  const openForward = Effect.gen(function* () {
    const endpoint = yield* reserveOrigin({ originPort: input.originPort })
    const tunnel = yield* ssh.tunnel({ sshTarget: input.sshTarget, remotePort: launch.port, localAddress: endpoint.address, localPort: endpoint.port })
    // DSH's subprocess handles carry no OS pid, so the listener on this fresh port is how the tunnel's pid is learned.
    const listener = yield* holders.describe({ port: endpoint.port })
    // The record is what lets the next DSH start stop this forward instead of finding its port taken.
    yield* ledger.record({
      pid: listener?.pid ?? 0,
      ownerPid: process.pid,
      localPort: endpoint.port,
      remotePort: launch.port,
      sshTarget: input.sshTarget,
      runtimeId: input.runtimeId,
    })
    yield* Effect.addFinalizer(() => ledger.forget({ port: endpoint.port }))
    return { endpoint, tunnel }
  })
  // ssh binds the probed ephemeral port only later, so another process can take it first; ExitOnForwardFailure makes that a TunnelFailed.
  const { endpoint, tunnel } = yield* input.originPort === undefined
    ? openForward.pipe(Effect.retry({ times: 2, while: error => error._tag === 'TunnelFailed' }))
    : openForward
  const localLaunchUrl = `http://${endpoint.address}:${endpoint.port}/?token=${encodeURIComponent(launch.token)}`
  return yield* connectGateway({
    launchUrl: localLaunchUrl,
    transport: origin => Effect.succeed({ origin: origin.origin, launchUrl: localLaunchUrl, closed: tunnel.closed }),
  }).pipe(
    // SSH and the forward worked, so nothing listens behind the launch file: DSH there stopped without removing it.
    Effect.catchTag('GatewayUnreachable', () => Effect.fail(new RuntimeNotRunning({ reason: 'closed-port' }))),
  )
})

/** Cheapest proof that SSH reaches the machine with BatchMode keys: run `true`. */
const probe = Effect.fnUntraced(function* (input: { readonly sshTarget: string }) {
  const ssh = yield* Ssh
  yield* ssh.exec({ sshTarget: input.sshTarget, command: 'true' })
})

/** DSH homes under the remote user's home that publish a launch file, newest first. Paths only, never contents. */
const discoverHomes = Effect.fnUntraced(function* (input: { readonly sshTarget: string }) {
  const ssh = yield* Ssh
  const output = yield* ssh.exec({
    sshTarget: input.sshTarget,
    command:
      "find \"$HOME\" -maxdepth 7 -type f \\( -path '*/plugins/multi-host/launch.json' -o -path '*/runtime/web-url' \\) -not -path '*/node_modules/*' -print0 2>/dev/null | xargs -0 ls -t 2>/dev/null | head -20",
  })
  const homes = new Map<string, 'multi-host' | 'web-url'>()
  for (const line of output.split('\n')) {
    const path = line.trim()
    const multiHost = /^(\/.+)\/plugins\/multi-host\/launch\.json$/.exec(path)
    const webUrl = /^(\/.+)\/runtime\/web-url$/.exec(path)
    const home = multiHost?.[1] ?? webUrl?.[1]
    if (home !== undefined && !homes.has(home)) homes.set(home, multiHost === null ? 'web-url' : 'multi-host')
  }
  return [...homes.entries()].map(([path, source]) => ({ path, source }))
})

export class SshConnector {
  static readonly connect = connect
  static readonly probe = probe
  static readonly discoverHomes = discoverHomes
}
