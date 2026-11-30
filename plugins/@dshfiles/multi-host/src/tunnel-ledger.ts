import { Clock, Context, Effect, FileSystem, Layer, Option, Path, Schema } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { localCommand, type LocalCommandRunner } from './local-command.js'
import { MultiHostPaths } from './paths.js'
import { PortHolders } from './port-holder.js'
import { SchemaFields } from './schema.js'

const loopbackAddress = '127.0.0.1'
/** How long a stopped forward gets before SIGKILL, and how long a pinned port waits for it to let go. */
const stopGraceMs = 1_500
const noFiles: ReadonlyArray<string> = []
const stopPollMs = 100

const portNumber = Schema.Number.check(Schema.isFinite(), Schema.isInt(), Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(65_535))
const pidNumber = Schema.Number.check(Schema.isFinite(), Schema.isInt(), Schema.isGreaterThan(0))

/** One `-L` forward this machine opened, written where the next DSH start finds it. */
const tunnelRecordSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  /** The forwarding process, or 0 when the listener's pid could not be read at open time; the port still names it. */
  pid: Schema.Number.check(Schema.isFinite(), Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  /** The DSH process that opened the forward; once it is gone, the forward is a leftover. */
  ownerPid: pidNumber,
  localPort: portNumber,
  remotePort: portNumber,
  sshTarget: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255)),
  runtimeId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  startedAt: SchemaFields.dateTimeString,
})

export type TunnelRecord = Schema.Schema.Type<typeof tunnelRecordSchema>

export interface TunnelRecordInput {
  readonly pid: number
  readonly ownerPid: number
  readonly localPort: number
  readonly remotePort: number
  readonly sshTarget: string
  readonly runtimeId: string
}

export interface TunnelSweepResult {
  readonly killed: number
  readonly dropped: number
  readonly kept: number
}

const decodeRecord = Schema.decodeUnknownOption(Schema.fromJsonString(tunnelRecordSchema))

/** The forward spec ssh was given, which its own command line still carries. */
const forwardOf = (record: TunnelRecord): string => `${loopbackAddress}:${record.localPort}:127.0.0.1:${record.remotePort}`

const errorCodeSchema = Schema.Struct({ code: Schema.String })
const errorCodeOf = (cause: unknown): string | undefined =>
  Option.getOrUndefined(Option.map(Schema.decodeUnknownOption(errorCodeSchema)(cause), value => value.code))

const isAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM means the pid exists and belongs to someone else: alive, just not ours to signal.
    return errorCodeOf(error) === 'EPERM'
  }
}

const signal = (input: { readonly pid: number; readonly signal: NodeJS.Signals }): void => {
  if (input.pid === process.pid || input.pid <= 1) return
  try {
    process.kill(input.pid, input.signal)
  } catch {
    // Already gone: the port it held is free.
  }
}

/** The command line `ps` reports for a pid, or undefined once it is gone. */
const commandOf = (input: { readonly spawner: LocalCommandRunner; readonly pid: number }) =>
  localCommand({ spawner: input.spawner, command: 'ps', args: ['-o', 'pid=,command=', '-p', String(input.pid)] })

/**
 * Only a recorded pid that still runs that exact forward for that exact target is ours to stop: never a pattern, never
 * a recycled pid that now runs something else.
 */
const isRecordedForward = (input: { readonly command: string | undefined; readonly record: TunnelRecord }): boolean =>
  input.command !== undefined && input.command.includes(`-L ${forwardOf(input.record)}`) && input.command.includes(input.record.sshTarget)

const waitGone = Effect.fnUntraced(function* (pid: number) {
  for (let waited = 0; waited <= stopGraceMs; waited += stopPollMs) {
    if (!isAlive(pid)) return true
    yield* Effect.sleep(`${stopPollMs} millis`)
  }
  return !isAlive(pid)
})

/** Stop one recorded forward after verifying that pid still runs it; false when nothing holds it any more. */
const stopRecorded = Effect.fnUntraced(function* (input: {
  readonly spawner: LocalCommandRunner
  readonly holders: PortHolders['Service']
  readonly record: TunnelRecord
}) {
  // The recorded pid is exact, but a recycled one is not ours; the listener on the recorded port is the fallback.
  const listening = yield* input.holders.describe({ port: input.record.localPort })
  const candidates = [...new Set([input.record.pid, listening?.pid ?? 0])].filter(pid => pid > 1 && pid !== process.pid)
  for (const pid of candidates) {
    const command = yield* commandOf({ spawner: input.spawner, pid })
    if (!isRecordedForward({ command, record: input.record })) continue
    yield* Effect.sync(() => signal({ pid, signal: 'SIGTERM' }))
    if (yield* waitGone(pid)) return true
    yield* Effect.sync(() => signal({ pid, signal: 'SIGKILL' }))
    yield* waitGone(pid)
    return true
  }
  return false
})

/**
 * Every ssh forward this machine opened, one file per tunnel in `plugins/multi-host/tunnels/`. A forward outlives a
 * crashed DSH, so the record of who opened it is what lets the next start stop it instead of leaving a pinned loopback
 * origin unusable. Records are best-effort: an unwritable data directory never blocks a connect.
 */
export class TunnelLedger extends Context.Service<
  TunnelLedger,
  {
    /** Write the record a later start reads. */
    readonly record: (input: TunnelRecordInput) => Effect.Effect<void>
    /** Remove the record of the forward on `port`; a missing one is fine. */
    readonly forget: (input: { readonly port: number }) => Effect.Effect<void>
    readonly records: Effect.Effect<readonly TunnelRecord[]>
    /** Stop a recorded leftover holding `port`; true when one was stopped and the port should be retried. */
    readonly reclaim: (input: { readonly port: number }) => Effect.Effect<boolean>
    /** Stop every recorded forward whose owner DSH is gone. */
    readonly sweep: Effect.Effect<TunnelSweepResult>
  }
>()('@dshfiles/multi-host/TunnelLedger') {
  static readonly layer = Layer.effect(
    TunnelLedger,
    Effect.gen(function* () {
      const paths = yield* MultiHostPaths
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = paths.dataPath('tunnels')
      const fileFor = (port: number): string => path.join(directory, `${port}.json`)

      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const holders = yield* PortHolders
      const records = Effect.gen(function* () {
        const names = yield* fileSystem.readDirectory(directory).pipe(Effect.catchCause(() => Effect.succeed(noFiles)))
        const found: TunnelRecord[] = []
        for (const name of names) {
          if (!name.endsWith('.json')) continue
          const text = yield* fileSystem.readFileString(path.join(directory, name)).pipe(Effect.orElseSucceed(() => undefined))
          if (text === undefined) continue
          const decoded = Option.getOrUndefined(decodeRecord(text))
          if (decoded !== undefined) found.push(decoded)
        }
        return found
      }).pipe(Effect.withSpan('multi-host tunnel records'))

      const forget = Effect.fnUntraced(function* (input: { readonly port: number }) {
        yield* fileSystem.remove(fileFor(input.port), { force: true }).pipe(Effect.ignore)
      })

      const record = Effect.fnUntraced(function* (input: TunnelRecordInput) {
        const now = yield* Clock.currentTimeMillis
        const body = `${JSON.stringify({ schemaVersion: 1, ...input, startedAt: new Date(now).toISOString() } satisfies TunnelRecord)}\n`
        yield* Effect.gen(function* () {
          yield* fileSystem.makeDirectory(directory, { recursive: true })
          yield* fileSystem.writeFileString(fileFor(input.localPort), body)
        }).pipe(Effect.catchCause(cause => Effect.logWarning('multi-host: tunnel record could not be written', cause)))
      })

      /** The pids a record can still be running as: the recorded one and whatever listens on its port now. */
      const pidsOf = Effect.fnUntraced(function* (record: TunnelRecord) {
        const listening = yield* holders.describe({ port: record.localPort })
        return [...new Set([record.pid, listening?.pid ?? 0])].filter(pid => pid > 1 && pid !== process.pid)
      })

      const reclaim = Effect.fn('multi-host stale tunnel reclaim')(function* (input: { readonly port: number }) {
        const stale = (yield* records).filter(record => record.localPort === input.port && !isAlive(record.ownerPid))
        let killed = false
        for (const entry of stale) {
          const stopped = yield* stopRecorded({ spawner, holders, record: entry })
          if (stopped) {
            killed = true
            yield* forget({ port: entry.localPort })
            continue
          }
          // Nothing that forward could still be running as: the record is garbage.
          if (!(yield* pidsOf(entry)).some(pid => isAlive(pid))) yield* forget({ port: entry.localPort })
        }
        yield* Effect.annotateCurrentSpan({
          'dshx.multi-host.port': input.port,
          'dshx.multi-host.stale_tunnels': stale.length,
          'dshx.multi-host.killed': killed,
        })
        return killed
      })

      const sweep = Effect.fn('multi-host stale tunnel sweep')(function* () {
        let killed = 0
        let dropped = 0
        let kept = 0
        for (const entry of yield* records) {
          // A forward that already exited leaves only a record to drop.
          const pids = yield* pidsOf(entry)
          if (!pids.some(pid => isAlive(pid))) {
            yield* forget({ port: entry.localPort })
            dropped += 1
            continue
          }
          if (isAlive(entry.ownerPid)) {
            kept += 1
            continue
          }
          if (yield* stopRecorded({ spawner, holders, record: entry })) {
            killed += 1
            yield* forget({ port: entry.localPort })
            continue
          }
          // Nothing we could verify as this forward holds it: keep the record for a later sweep.
          dropped += 1
        }
        yield* Effect.annotateCurrentSpan({ 'dshx.multi-host.killed': killed, 'dshx.multi-host.dropped': dropped, 'dshx.multi-host.kept': kept })
        return { killed, dropped, kept } satisfies TunnelSweepResult
      })

      return TunnelLedger.of({ record, forget, records, reclaim, sweep: Effect.suspend(sweep) })
    }),
  )
}
