import { hostname, homedir, userInfo } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { Context, Effect, FileSystem, Layer, Option, Schema } from 'effect'
import { OpenInIdeUi } from './ui-model.js'

/** Where JetBrains Gateway installs IDE backends on the remote machine, relative to that user's home. */
export const GATEWAY_DIST = ['.cache', 'JetBrains', 'RemoteDev', 'dist'] as const

/** No IDE backend on this Host for Gateway to start with `deploy=false`. */
export class GatewayBackendMissing extends Schema.TaggedError<GatewayBackendMissing>()(
  'GatewayBackendMissing',
  { application: Schema.String, idePath: Schema.optional(Schema.String), notAbsolute: Schema.optional(Schema.Boolean), searched: Schema.String },
  { dshxWireCode: 'gateway-backend-missing' },
) {
  override get message(): string {
    if (this.idePath !== undefined && this.notAbsolute === true)
      return `The IDE backend folder ${this.idePath}, set in Settings › dshfiles-open-in-ide › idePath, is not an absolute path. Write it from / or ~/ (for example ~/.cache/JetBrains/RemoteDev/dist/<folder>), or clear it to pick the newest ${this.application} backend under ${this.searched}.`
    if (this.idePath !== undefined)
      return `The IDE backend folder ${this.idePath}, set in Settings › dshfiles-open-in-ide › idePath, does not exist on this Host. Fix that path, or clear it to pick the newest ${this.application} backend under ${this.searched}.`
    return `No ${this.application} backend is installed on this Host (nothing under ${this.searched} names it), so no Gateway link was made. Connect once with JetBrains Gateway (Remote Development › SSH) so it installs the backend, or set its folder in Settings › dshfiles-open-in-ide › idePath, or set application to a JetBrains IDE such as Rider.`
  }
}

/** Gateway needs an SSH user, and neither the setting nor this machine names one. */
export class GatewayUserUnknown extends Schema.TaggedError<GatewayUserUnknown>()('GatewayUserUnknown', {}, { dshxWireCode: 'gateway-user-unknown' }) {
  override get message(): string {
    return 'The user running DSH has no name on this machine, so no Gateway link was made. Set sshUser in Settings › dshfiles-open-in-ide to the SSH user your computer connects as.'
  }
}

/** The OS user name; `userInfo()` throws for a uid without a passwd entry (some containers), so fall back to `$USER`, else null. */
const currentUser = (): string | null => {
  try {
    return userInfo().username
  } catch {
    const fromEnv = process.env['USER']?.trim()
    return fromEnv === undefined || fromEnv.length === 0 ? null : fromEnv
  }
}

/** Lower-case letters and digits only, so `IntelliJ IDEA` matches an `…IntelliJIdea…` backend directory. */
const comparable = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/gu, '')

export interface GatewayLinkInput {
  readonly idePath: string
  readonly projectPath: string
  readonly host: string
  readonly port: number
  readonly user: string
}

/** A `jetbrains-gateway://connect#…` SSH link that starts the installed backend `idePath` on `projectPath`. It carries no secret. */
export const gatewayLink = (input: GatewayLinkInput): string => {
  const fields: ReadonlyArray<readonly [string, string]> = [
    ['idePath', input.idePath],
    ['projectPath', input.projectPath],
    ['host', input.host],
    ['port', String(input.port)],
    ['user', input.user],
    ['type', 'ssh'],
    ['deploy', 'false'],
  ]
  return `jetbrains-gateway://connect#${fields.map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&')}`
}

const SOLUTION = /\.slnx?$/iu

/** The single `.sln`/`.slnx` at the folder root when exactly one exists, else the folder itself. */
export const projectPathFor = (folder: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const entries = yield* fs.readDirectory(folder).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    const files = yield* Effect.forEach(
      entries.filter(entry => SOLUTION.test(entry)),
      entry =>
        fs.stat(join(folder, entry)).pipe(
          Effect.map(info => (info.type === 'File' ? [entry] : [])),
          Effect.orElseSucceed((): string[] => []),
        ),
      { concurrency: 'unbounded' },
    )
    const solutions = files.flat()
    return solutions.length === 1 && solutions[0] !== undefined ? join(folder, solutions[0]) : folder
  })

/** Facts about the machine running this Host, which Gateway connects back to. Tests replace it. */
export class HostMachine extends Context.Service<
  HostMachine,
  {
    readonly platform: string
    readonly hostname: string
    /** Null when the OS knows no name for the user running DSH; only Gateway mode needs it. */
    readonly user: string | null
    readonly home: string
  }
>()('@dshfiles/open-in-ide/HostMachine') {
  static readonly layer = (overrides: { readonly platform?: string | undefined; readonly home?: string | undefined } = {}) =>
    Layer.sync(HostMachine, () =>
      HostMachine.of({
        platform: overrides.platform ?? process.platform,
        hostname: hostname(),
        user: currentUser(),
        home: overrides.home ?? homedir(),
      }),
    )
}

/** Finds the IDE backend Gateway installed on this Host. */
export class GatewayBackends extends Context.Service<
  GatewayBackends,
  {
    /** The configured `idePath` when set (it must exist), else the newest backend directory whose name contains the application. */
    readonly find: (input: { readonly application: string; readonly idePath: string }) => Effect.Effect<string, GatewayBackendMissing>
  }
>()('@dshfiles/open-in-ide/GatewayBackends') {
  static readonly layer = Layer.effect(
    GatewayBackends,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const machine = yield* HostMachine
      const dist = join(machine.home, ...GATEWAY_DIST)

      const modified = (path: string) =>
        fs.stat(path).pipe(
          Effect.map(info => (info.type === 'Directory' ? Option.match(info.mtime, { onNone: () => 0, onSome: date => date.getTime() }) : null)),
          Effect.orElseSucceed(() => null),
        )

      const find = Effect.fn('open-in-ide gateway backend')(function* (input: { readonly application: string; readonly idePath: string }) {
        const configured = input.idePath.trim()
        if (configured.length > 0) {
          const idePath = configured === '~' || configured.startsWith('~/') ? join(machine.home, configured.slice(1)) : configured
          if (!isAbsolute(idePath))
            return yield* new GatewayBackendMissing({ application: input.application, idePath: configured, notAbsolute: true, searched: dist })
          if ((yield* modified(idePath)) === null) return yield* new GatewayBackendMissing({ application: input.application, idePath, searched: dist })
          return idePath
        }
        // `Rider` and `/Applications/Rider.app` both match a `…Rider…` backend directory.
        const name = comparable(OpenInIdeUi.applicationName(input.application))
        const entries = yield* fs.readDirectory(dist).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
        const candidates = yield* Effect.forEach(
          entries.filter(entry => name.length > 0 && comparable(entry).includes(name)),
          entry => Effect.map(modified(join(dist, entry)), time => ({ path: join(dist, entry), time })),
          { concurrency: 'unbounded' },
        )
        const best = candidates
          .flatMap(candidate => (candidate.time === null ? [] : [{ path: candidate.path, time: candidate.time }]))
          .reduce<{ readonly path: string; readonly time: number } | undefined>(
            (newest, candidate) => (newest === undefined || candidate.time > newest.time ? candidate : newest),
            undefined,
          )
        yield* Effect.annotateCurrentSpan({ 'open_in_ide.backend_found': best !== undefined })
        if (best === undefined) return yield* new GatewayBackendMissing({ application: input.application, searched: dist })
        return best.path
      })

      return GatewayBackends.of({ find })
    }),
  )
}
