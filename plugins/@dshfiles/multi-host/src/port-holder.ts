import { Context, Effect, Layer } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { localCommand } from './local-command.js'

/** The process holding a TCP port: enough to name it in a failure and for the user to act on. */
export interface PortHolder {
  readonly pid: number
  readonly command: string
}

const pidOf = (value: string | undefined): number | undefined => {
  const pid = Number(value)
  return Number.isInteger(pid) && pid > 0 ? pid : undefined
}

/** `lsof -Fpc`: one `p<pid>` line and one `c<command>` line per process. */
const fromLsof = (output: string): PortHolder | undefined => {
  const lines = output
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0)
  const pid = pidOf(lines.find(line => line.startsWith('p'))?.slice(1))
  const command = lines.find(line => line.startsWith('c'))?.slice(1)
  if (pid === undefined || command === undefined || command.length === 0) return undefined
  return { pid, command }
}

/** `ss -ltnp`: `users:(("<command>",pid=<pid>,fd=<fd>))`. */
const fromSs = (output: string): PortHolder | undefined => {
  const match = /users:\(\("([^"]+)",pid=(\d+)/.exec(output)
  const pid = pidOf(match?.[2])
  if (pid === undefined || match?.[1] === undefined) return undefined
  return { pid, command: match[1] }
}

/**
 * Which process listens on `port`, read from `lsof` and then `ss`: the recovery hint names it instead of reporting a
 * bare unavailable address. Undefined when neither tool can say, which the caller states in its own hint.
 */
export class PortHolders extends Context.Service<
  PortHolders,
  {
    readonly describe: (input: { readonly port: number }) => Effect.Effect<PortHolder | undefined>
  }
>()('@dshfiles/multi-host/PortHolders') {
  static readonly layer = Layer.effect(
    PortHolders,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const describe = Effect.fn('multi-host port holder describe')(function* (input: { readonly port: number }) {
        const viaLsof = yield* localCommand({ spawner, command: 'lsof', args: ['-nP', `-iTCP:${input.port}`, '-sTCP:LISTEN', '-Fpc'] })
        const lsofHolder = viaLsof === undefined ? undefined : fromLsof(viaLsof)
        if (lsofHolder !== undefined) return lsofHolder
        const viaSs = yield* localCommand({ spawner, command: 'ss', args: ['-H', '-ltnp', `sport = :${input.port}`] })
        return viaSs === undefined ? undefined : fromSs(viaSs)
      })
      return PortHolders.of({ describe })
    }),
  )
}
