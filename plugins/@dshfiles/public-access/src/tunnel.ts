import { homedir } from 'node:os'
import { SecretReferenceResolver } from '@dshfiles/credential-port/effect'
import { DshxPlugin } from '@dshfiles/dshx/effect'
import {
  type Cause,
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Fiber,
  FiberHandle,
  Layer,
  Option,
  type PlatformError,
  Ref,
  Schedule,
  Schema,
  Stream,
  SubscriptionRef,
} from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import type { PublicAccessStatus } from './api.js'
import { ProbeRequest } from './probe-request.js'
import { PROBE_PATH, Router } from './router.js'
import { PublicAccessModel, PublicAccessSettingsService, type TunnelConfig } from './settings.js'

export type TunnelStatus = Omit<PublicAccessStatus, 'router' | 'routes'>

const QUICK_URL = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/
const NAMED_CONNECTED = /Registered tunnel connection/i
const COMMAND_TIMEOUT = Duration.seconds(30)
const PROBE_WINDOW_MS = 90_000
const PROBE_INTERVAL = Duration.seconds(3)
const REPROBE_EVERY = Duration.minutes(5)
const MAX_OUTPUT = 4_000
/** The link Tailscale prints when an admin must first allow Funnel, Serve or HTTPS for this machine. */
const APPROVAL_URL = /https:\/\/login\.tailscale\.com\/\S+/

/** A failure of the tunnel process or its setup; the message says what to change. */
class TunnelFailure extends Schema.TaggedError<TunnelFailure>()('TunnelFailure', { reason: Schema.String }) {
  override get message(): string {
    return this.reason
  }
}

const notFoundHint = (executable: string, setting: string, nixPackage: string) =>
  `${executable} was not found. Install it (Nix: pkgs.${nixPackage}) or set Settings › Public access › ${setting} to its absolute path.`

const isNotFound = (error: PlatformError.PlatformError | Cause.TimeoutError): boolean => error._tag === 'PlatformError' && error.reason._tag === 'NotFound'

/** Tailscale's own words, turned into the step that fixes them. */
const tailscaleHint = (output: string, mode: 'funnel' | 'serve', approvalUrl?: string): string => {
  if (approvalUrl !== undefined)
    return mode === 'funnel'
      ? `Funnel is not enabled on your tailnet for this machine. Open ${approvalUrl} to allow it (one click, as a tailnet admin), then press Restart.`
      : `Tailscale needs your approval before this machine can serve HTTPS. Open ${approvalUrl}, then press Restart.`
  if (/funnel.*not (enabled|available|allowed)|nodeAttrs|requires.*funnel|Funnel is not enabled/i.test(output))
    return 'Funnel is not allowed for this machine. In the Tailscale admin console, enable HTTPS certificates and add the "funnel" node attribute for it in the access policy, then restart public access.'
  if (/access denied|permission denied|--operator/i.test(output))
    return 'This user may not change Tailscale serve settings. Run "sudo tailscale set --operator=$USER" once, then restart public access.'
  if (/https.*not enabled|enable HTTPS|certificates/i.test(output))
    return 'HTTPS is off for your tailnet. Enable HTTPS certificates in the Tailscale admin console (DNS page), then restart public access.'
  if (/not logged in|NeedsLogin|stopped/i.test(output)) return 'Tailscale is not connected. Run "tailscale up", then restart public access.'
  return `tailscale ${mode} failed: ${output.trim().slice(0, 300) || 'no output'}. Run the same command by hand to see why.`
}

const tailscaleStatusSchema = Schema.fromJsonString(
  Schema.Struct({ BackendState: Schema.optional(Schema.String), Self: Schema.optional(Schema.Struct({ DNSName: Schema.optional(Schema.String) })) }),
)

/** Publishes the router through the configured provider and keeps it there: restarts a dead tunnel, re-probes its URL. */
export class Tunnel extends Context.Service<
  Tunnel,
  {
    readonly status: Effect.Effect<TunnelStatus>
    readonly restart: Effect.Effect<void>
  }
>()('@dshfiles/public-access/Tunnel') {
  static readonly layer = Layer.effect(
    Tunnel,
    Effect.gen(function* () {
      const settings = yield* PublicAccessSettingsService
      const router = yield* Router
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const resolver = yield* SecretReferenceResolver
      const status = yield* SubscriptionRef.make<TunnelStatus>({ provider: 'off', state: 'off', publicUrl: null, message: null, verifiedAt: null })
      const setStatus = (patch: Partial<TunnelStatus>) => SubscriptionRef.update(status, current => ({ ...current, ...patch }))
      const handle = yield* FiberHandle.make()
      const current = yield* Ref.make<{ readonly config: TunnelConfig; readonly port: number } | undefined>(undefined)

      /**
       * Run one bounded command and return its exit code and (bounded) combined output. Tailscale prints an approval
       * link ("Funnel is not enabled… visit https://login.tailscale.com/…") and then waits; that link ends the run at
       * once, and a command that never answers ends after COMMAND_TIMEOUT. Closing the scope stops the process.
       */
      const runCommand = (executable: string, args: ReadonlyArray<string>) =>
        Effect.scoped(
          Effect.gen(function* () {
            const child = yield* spawner.spawn(
              ChildProcess.make(executable, [...args], { stdin: 'ignore', env: { HOME: homedir() }, forceKillAfter: Duration.seconds(2) }),
            )
            const output = yield* Ref.make('')
            const approval = yield* Deferred.make<string>()
            const reader = yield* child.all.pipe(
              Stream.decodeText(),
              Stream.runForEach(chunk =>
                Ref.updateAndGet(output, previous => `${previous}${chunk}`.slice(0, MAX_OUTPUT)).pipe(
                  Effect.flatMap(text => {
                    const url = APPROVAL_URL.exec(text)?.[0]
                    return url === undefined ? Effect.void : Deferred.succeed(approval, url)
                  }),
                ),
              ),
              Effect.ignore,
              Effect.forkScoped,
            )
            const ended = yield* Effect.raceFirst(
              child.exitCode.pipe(Effect.map(code => ({ code: Number(code), approvalUrl: undefined }))),
              Deferred.await(approval).pipe(Effect.map(url => ({ code: -1, approvalUrl: url }))),
            ).pipe(Effect.timeoutOption(COMMAND_TIMEOUT))
            // Let the reader take the last lines a process wrote just before it exited.
            yield* Fiber.join(reader).pipe(Effect.timeoutOption(Duration.seconds(1)))
            const text = yield* Ref.get(output)
            return Option.match(ended, {
              onNone: () => ({ code: -1, approvalUrl: undefined, output: `${text}\n(no answer after ${String(Duration.toSeconds(COMMAND_TIMEOUT))} s)` }),
              onSome: result => ({ ...result, output: text }),
            })
          }),
        )

      /** GET <url>/.well-known/dsh-public-access and compare the router's nonce: proof the URL reaches this router. */
      const probeOnce = (url: string) =>
        Effect.tryPromise({
          try: async signal => {
            const response = await ProbeRequest.get(`${url}${PROBE_PATH}`, AbortSignal.any([signal, AbortSignal.timeout(8_000)]))
            if (response.status < 200 || response.status >= 300) throw new Error(`HTTP ${String(response.status)}`)
            if (response.body.trim() !== router.nonce) throw new Error('another server answered')
            return true
          },
          catch: error => (error instanceof Error ? error.message : String(error)),
        })

      /** Probe until it answers or the window ends; then keep re-probing so the state follows reality. */
      const watch = (url: string) =>
        Effect.gen(function* () {
          const started = yield* Clock.currentTimeMillis
          let lastError = 'no answer'
          for (;;) {
            const result = yield* Effect.result(probeOnce(url))
            const now = yield* Clock.currentTimeMillis
            if (result._tag === 'Success') {
              yield* setStatus({ state: 'ready', publicUrl: url, message: null, verifiedAt: now })
              yield* Effect.sleep(REPROBE_EVERY)
              continue
            }
            lastError = result.failure
            const within = now - started < PROBE_WINDOW_MS
            if (!within || (yield* SubscriptionRef.get(status)).state === 'ready')
              yield* setStatus({
                state: 'unverified',
                publicUrl: url,
                message: `${url} did not reach the public router (${lastError}). Check that the tunnel forwards to http://127.0.0.1:<router port> and that this machine can resolve its own public hostname; retrying.`,
              })
            yield* Effect.sleep(within ? PROBE_INTERVAL : Duration.seconds(30))
          }
        }).pipe(Effect.withSpan('public access probe'))

      /** The exit code, or a failure naming the fix when the executable never ran (a missing absolute path fails here, not at spawn). */
      const cloudflaredExit = (child: ChildProcessSpawner.ChildProcessHandle) =>
        child.exitCode.pipe(
          Effect.map(Number),
          Effect.mapError(
            error =>
              new TunnelFailure({
                reason: isNotFound(error)
                  ? notFoundHint('cloudflared', 'Cloudflared path', 'cloudflared')
                  : `cloudflared stopped: ${String(error).slice(0, 300)}`,
              }),
          ),
        )

      const lines = (child: ChildProcessSpawner.ChildProcessHandle) => child.all.pipe(Stream.decodeText(), Stream.splitLines)

      const cloudflareQuick = (config: TunnelConfig, port: number) =>
        Effect.scoped(
          Effect.gen(function* () {
            yield* setStatus({ state: 'starting', publicUrl: null, message: 'Starting a Cloudflare quick tunnel…', verifiedAt: null })
            const child = yield* spawner
              .spawn(
                ChildProcess.make(config.cloudflaredPath, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${String(port)}`], {
                  stdin: 'ignore',
                  env: { HOME: homedir() },
                  forceKillAfter: Duration.seconds(5),
                }),
              )
              .pipe(
                Effect.mapError(
                  error =>
                    new TunnelFailure({
                      reason: isNotFound(error)
                        ? notFoundHint('cloudflared', 'Cloudflared path', 'cloudflared')
                        : `cloudflared did not start: ${String(error)}`,
                    }),
                ),
              )
            const watcher = yield* FiberHandle.make()
            yield* lines(child).pipe(
              Stream.runForEach(line => {
                const url = QUICK_URL.exec(line)?.[0]
                return url === undefined
                  ? Effect.void
                  : Effect.andThen(setStatus({ publicUrl: url }), FiberHandle.run(watcher, watch(url), { onlyIfMissing: true }))
              }),
              Effect.ignore,
              Effect.forkScoped,
            )
            const code = yield* cloudflaredExit(child)
            return yield* new TunnelFailure({ reason: `cloudflared exited (code ${String(code)}); restarting it. Quick tunnels get a new URL each time.` })
          }),
        )

      const cloudflareNamed = (config: TunnelConfig, port: number) =>
        Effect.scoped(
          Effect.gen(function* () {
            const base = PublicAccessModel.httpsBase(config.cloudflareHostname === '' ? '' : `https://${config.cloudflareHostname.replace(/^https?:\/\//, '')}`)
            if ('problem' in base)
              return yield* new TunnelFailure({
                reason: 'Set Settings › Public access › Cloudflare hostname to the hostname your tunnel routes to the router.',
              })
            const token = yield* resolver
              .resolve({ referenceText: config.cloudflareToken, environmentValue: undefined })
              .pipe(Effect.orElseSucceed(() => Option.none<string>()))
            if (Option.isNone(token) || token.value.trim() === '')
              return yield* new TunnelFailure({
                reason:
                  'Set Settings › Public access › Cloudflare token to a secret reference (secret:ALIAS) holding the tunnel token from the Cloudflare dashboard.',
              })
            yield* setStatus({
              state: 'starting',
              publicUrl: base.url,
              message: `Connecting the Cloudflare tunnel. Its public hostname must route to http://127.0.0.1:${String(port)}.`,
              verifiedAt: null,
            })
            const child = yield* spawner
              .spawn(
                ChildProcess.make(config.cloudflaredPath, ['tunnel', '--no-autoupdate', 'run'], {
                  stdin: 'ignore',
                  // The token goes through the environment, never argv, so it stays out of process listings.
                  env: { HOME: homedir(), TUNNEL_TOKEN: token.value.trim() },
                  forceKillAfter: Duration.seconds(5),
                }),
              )
              .pipe(
                Effect.mapError(
                  error =>
                    new TunnelFailure({
                      reason: isNotFound(error)
                        ? notFoundHint('cloudflared', 'Cloudflared path', 'cloudflared')
                        : `cloudflared did not start: ${String(error)}`,
                    }),
                ),
              )
            const watcher = yield* FiberHandle.make()
            const tail = yield* Ref.make('')
            yield* lines(child).pipe(
              Stream.runForEach(line =>
                Ref.update(tail, previous => `${previous}\n${line}`.slice(-1_000)).pipe(
                  Effect.andThen(NAMED_CONNECTED.test(line) ? FiberHandle.run(watcher, watch(base.url), { onlyIfMissing: true }) : Effect.void),
                ),
              ),
              Effect.ignore,
              Effect.forkScoped,
            )
            const code = yield* cloudflaredExit(child)
            const output = yield* Ref.get(tail)
            const invalid = /Unauthorized|invalid.*token|Invalid tunnel secret|not found/i.test(output)
            return yield* new TunnelFailure({
              reason: invalid
                ? 'Cloudflare refused the tunnel token. Copy a fresh token from the Cloudflare dashboard into the Secret Catalog alias, then restart public access.'
                : `cloudflared exited (code ${String(code)}); restarting it.`,
            })
          }),
        )

      const tailscale = (config: TunnelConfig, port: number, mode: 'funnel' | 'serve') =>
        Effect.scoped(
          Effect.gen(function* () {
            const httpsPort = `--https=${String(config.tailscaleHttpsPort)}`
            const run = (args: ReadonlyArray<string>) =>
              runCommand(config.tailscalePath, args).pipe(
                Effect.mapError(
                  error =>
                    new TunnelFailure({
                      reason: isNotFound(error)
                        ? notFoundHint('tailscale', 'Tailscale path', 'tailscale')
                        : `tailscale ${mode} did not finish: ${String(error)}`,
                    }),
                ),
              )
            yield* setStatus({ state: 'starting', publicUrl: null, message: `Configuring tailscale ${mode}…`, verifiedAt: null })
            const enabled = yield* run([mode, '--bg', '--yes', httpsPort, `http://127.0.0.1:${String(port)}`])
            if (enabled.code !== 0) return yield* new TunnelFailure({ reason: tailscaleHint(enabled.output, mode, enabled.approvalUrl) })
            // Undo our serve/funnel entry when the provider changes or DSH stops; other entries stay untouched.
            yield* Effect.addFinalizer(() => Effect.ignore(run([mode, httpsPort, 'off'])))
            const described = yield* run(['status', '--json'])
            const dns = Option.getOrUndefined(Schema.decodeUnknownOption(tailscaleStatusSchema)(described.output))?.Self?.DNSName?.replace(/\.$/, '')
            if (dns === undefined || dns === '') return yield* new TunnelFailure({ reason: tailscaleHint(described.output, mode) })
            const url = config.tailscaleHttpsPort === 443 ? `https://${dns}` : `https://${dns}:${String(config.tailscaleHttpsPort)}`
            yield* setStatus({
              publicUrl: url,
              message: mode === 'serve' ? 'Tailscale Serve reaches only devices on your tailnet; use Funnel for internet senders.' : null,
            })
            return yield* watch(url)
          }),
        )

      const manual = (config: TunnelConfig) =>
        Effect.gen(function* () {
          const base = PublicAccessModel.httpsBase(config.manualUrl)
          if ('problem' in base)
            return yield* new TunnelFailure({
              reason: `Manual provider: ${base.problem} Set Settings › Public access › Manual URL to the HTTPS address that forwards to the router.`,
            })
          yield* setStatus({ state: 'starting', publicUrl: base.url, message: null, verifiedAt: null })
          return yield* watch(base.url)
        })

      const runProvider = (config: TunnelConfig, port: number): Effect.Effect<void, TunnelFailure> => {
        switch (config.provider) {
          case 'off':
            return setStatus({ provider: 'off', state: 'off', publicUrl: null, message: null, verifiedAt: null })
          case 'manual':
            return manual(config)
          case 'cloudflare-quick':
            return cloudflareQuick(config, port)
          case 'cloudflare-named':
            return cloudflareNamed(config, port)
          case 'tailscale-funnel':
            return tailscale(config, port, 'funnel')
          case 'tailscale-serve':
            return tailscale(config, port, 'serve')
        }
      }

      /** One provider for one router port, restarted after failures: quickly for crashes, slowly for setup problems. */
      const supervise = (config: TunnelConfig, port: number) =>
        setStatus({ provider: config.provider }).pipe(
          Effect.andThen(runProvider(config, port)),
          Effect.tapError(error => setStatus({ state: 'failed', message: error.reason, verifiedAt: null })),
          Effect.retry({
            // Exponential from 2 s, never more than a minute apart: a fixed token or policy is picked up without a restart.
            schedule: Schedule.min([Schedule.exponential(Duration.seconds(2)), Schedule.spaced(Duration.seconds(60))]),
          }),
          Effect.ignore,
          Effect.withSpan('public access tunnel', { attributes: { 'dshx.public_access.provider': config.provider } }),
        )

      const start = (key: { readonly config: TunnelConfig; readonly port: number }) =>
        Ref.set(current, key).pipe(Effect.andThen(FiberHandle.run(handle, supervise(key.config, key.port))))

      const routerPorts = router.changes.pipe(
        Stream.map(state => (state.state === 'listening' ? state.port : null)),
        Stream.filter((port): port is number => port !== null),
      )
      yield* DshxPlugin.worker(
        Stream.zipLatest(settings.changes.pipe(Stream.map(PublicAccessModel.tunnelConfigOf)), routerPorts).pipe(
          Stream.map(([config, port]) => ({ config, port })),
          Stream.changesWith((left, right) => left.port === right.port && PublicAccessModel.sameTunnelConfig(left.config, right.config)),
          Stream.runForEach(start),
        ),
      )

      const restart = Effect.gen(function* () {
        const key = yield* Ref.get(current)
        if (key !== undefined) yield* start(key)
      })

      return Tunnel.of({ status: SubscriptionRef.get(status), restart })
    }),
  )
}
