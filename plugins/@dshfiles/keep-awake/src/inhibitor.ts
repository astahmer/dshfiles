import { spawn } from 'node:child_process'
import { startSpan } from '@dshfiles/dshx/tracing'
import { Context, Effect, Exit, Layer, Schema } from 'effect'

/** A command that stops the machine from idling to sleep for as long as it runs. */
export interface InhibitorCommand {
  readonly executable: string
  readonly args: readonly string[]
  /** The tool a Host must have for this platform's inhibitor; named in the recovery when it is missing. */
  readonly tool: string
}

/** Windows has no CLI inhibitor: PowerShell pins the thread execution state in a loop instead. */
const WINDOWS_INHIBITOR = [
  'Add-Type -Namespace Dshx -Name KeepAwake -MemberDefinition',
  '\'[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);\'',
  '; while ($true) {',
  ' [void][Dshx.KeepAwake]::SetThreadExecutionState(0x80000001);',
  ' Start-Sleep -Seconds 30',
  '}',
].join(' ')

/**
 * macOS holds a caffeinate assertion for the lifetime of a pid, so the plugin's
 * own process is the witness: it exits with DSH, which releases the assertion
 * instead of leaving a stray inhibitor behind. Linux blocks idle and sleep
 * through systemd-inhibit, whose own child process is the hold.
 */
export const inhibitorCommand = (input: { readonly platform: NodeJS.Platform; readonly pid: number }): InhibitorCommand | null => {
  if (input.platform === 'darwin') return { executable: 'caffeinate', args: ['-i', '-w', String(input.pid)], tool: 'caffeinate' }
  if (input.platform === 'linux')
    return { executable: 'systemd-inhibit', args: ['--what=idle:sleep', '--mode=block', 'sleep', 'infinity'], tool: 'systemd-inhibit' }
  if (input.platform === 'win32')
    return { executable: 'powershell', args: ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_INHIBITOR], tool: 'powershell' }
  return null
}

/** The inhibitor could not start: the platform has none, or its tool is not installed. */
export class InhibitorUnavailable extends Schema.TaggedError<InhibitorUnavailable>()('InhibitorUnavailable', {
  /** The missing tool, or the platform when it offers no inhibitor at all. */
  tool: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `The ${this.tool} sleep inhibitor could not be started on this Host.`
  }
}

/** One held inhibition; stopping it lets the OS sleep again. */
export interface Inhibited {
  readonly stop: () => void
}

/** How the platform command becomes a running hold; tests replace it to avoid starting a real inhibitor. */
export type InhibitorSpawn = (command: InhibitorCommand) => Effect.Effect<Inhibited, InhibitorUnavailable>

/** The OS spawn: resolves once the child exists, fails when its executable is missing. */
export const spawnInhibitor: InhibitorSpawn = command =>
  Effect.callback<Inhibited, InhibitorUnavailable>(resume => {
    const child = spawn(command.executable, [...command.args], { stdio: 'ignore' })
    // The spawn is what decides: 'error' carries ENOENT for a tool that is not installed.
    child.once('error', cause => resume(Effect.fail(new InhibitorUnavailable({ tool: command.tool, cause }))))
    child.once('spawn', () => {
      // Unref'd so a Host shutdown never waits on the inhibitor, and killed explicitly on release.
      child.unref()
      resume(Effect.succeed({ stop: () => child.kill() }))
    })
  })

/** Starts the platform inhibitor as a child process and stops it on release. */
export class Inhibitor extends Context.Service<Inhibitor, { readonly hold: Effect.Effect<Inhibited, InhibitorUnavailable> }>()(
  '@dshfiles/keep-awake/Inhibitor',
) {
  static readonly layer = (input: { readonly platform: NodeJS.Platform; readonly pid: number; readonly spawn?: InhibitorSpawn }) =>
    Layer.succeed(
      Inhibitor,
      Inhibitor.of({
        hold: Effect.gen(function* () {
          const command = inhibitorCommand(input)
          if (command === null) return yield* new InhibitorUnavailable({ tool: input.platform })
          return yield* Effect.acquireUseRelease(
            Effect.sync(() => startSpan('keep-awake hold inhibitor', { attributes: { 'process.executable.name': command.tool } })),
            () => (input.spawn ?? spawnInhibitor)(command),
            (span, exit) =>
              Effect.sync(() => {
                if (Exit.isFailure(exit)) span.recordFailure(exit.cause)
                span.end()
              }),
          )
        }),
      }),
    )
}
