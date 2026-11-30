import { Duration, Effect, Option, type PlatformError } from 'effect'
import { ChildProcess } from 'effect/process'

const commandTimeout = Duration.seconds(4)

/** The one capability a probe needs from DSH's subprocess runtime: run it and read its standard output. */
export interface LocalCommandRunner {
  readonly string: (command: ChildProcess.Command) => Effect.Effect<string, PlatformError.PlatformError>
}

/**
 * One short local command's stdout, or undefined when it could not run or exited non-zero. `ps`, `lsof` and `ss` are
 * probes: a missing executable, a dead pid and an unsupported filter all mean "nothing to report", never a failure.
 */
export const localCommand = (input: { readonly spawner: LocalCommandRunner; readonly command: string; readonly args: readonly string[] }) =>
  input.spawner.string(ChildProcess.make(input.command, input.args, { stdin: 'ignore' })).pipe(
    Effect.timeoutOption(commandTimeout),
    Effect.catchCause(() => Effect.succeed(Option.none<string>())),
    Effect.map(Option.getOrUndefined),
  )
