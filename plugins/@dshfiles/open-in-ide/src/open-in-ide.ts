import type { ApiCaller } from '@dshfiles/dshx/api'
import { HostApis } from '@dshfiles/dshx/effect/host-apis'
import { jjIntegrationApi } from '@dshfiles/jj-integration/api'
import { Context, Duration, Effect, FileSystem, Layer, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import type { OpenTarget } from './api.js'
import { OpenInIdeSettings } from './settings.js'

const LAUNCH_TIMEOUT = Duration.seconds(15)

export class NoFolder extends Schema.TaggedError<NoFolder>()('NoFolder', { detail: Schema.String }, { dshxWireCode: 'no-folder' }) {
  override get message(): string {
    return `${this.detail} Open the thread first, or pass the folder path.`
  }
}

export class LaunchFailed extends Schema.TaggedError<LaunchFailed>()(
  'LaunchFailed',
  { application: Schema.String, detail: Schema.String, cause: Schema.optional(Schema.Defect()) },
  { dshxWireCode: 'launch-failed' },
) {
  override get message(): string {
    return `${this.application} could not be opened (${this.detail}). Check the application name in Settings › dshfiles-open-in-ide, for example Rider or Visual Studio Code.`
  }
}

/** Starts an application on a folder; tests replace it so nothing launches. */
export class Launcher extends Context.Service<
  Launcher,
  { readonly open: (input: { readonly application: string; readonly path: string }) => Effect.Effect<void, LaunchFailed> }
>()('@dshfiles/open-in-ide/Launcher') {
  /** macOS `open -a <application> <path>`: a JetBrains IDE that already shows the folder focuses that window. */
  static readonly macOs = Layer.effect(
    Launcher,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      return Launcher.of({
        open: input =>
          Effect.gen(function* () {
            const handle = yield* spawner.spawn(
              ChildProcess.make('open', ['-a', input.application, input.path], { stdin: 'ignore', forceKillAfter: Duration.seconds(1) }),
            )
            const [stderr, exitCode] = yield* Effect.all(
              [
                handle.stderr.pipe(
                  Stream.decodeText(),
                  Stream.runFold(
                    () => '',
                    (all, chunk) => (all + chunk).slice(-1_000),
                  ),
                ),
                handle.exitCode,
                Stream.runDrain(handle.stdout),
              ],
              { concurrency: 'unbounded' },
            )
            yield* Effect.annotateCurrentSpan({ 'process.exit.code': exitCode })
            if (exitCode !== 0) return yield* new LaunchFailed({ application: input.application, detail: stderr.trim() || `exit ${String(exitCode)}` })
          }).pipe(
            Effect.scoped,
            Effect.timeoutOrElse({
              duration: LAUNCH_TIMEOUT,
              orElse: () => Effect.fail(new LaunchFailed({ application: input.application, detail: 'it did not answer within 15 seconds' })),
            }),
            Effect.catchTag('PlatformError', cause =>
              Effect.fail(new LaunchFailed({ application: input.application, detail: '`open` could not be started', cause })),
            ),
            Effect.withSpan('open-in-ide launch', { kind: 'client', attributes: { 'open_in_ide.application': input.application } }),
          ),
      })
    }),
  )
}

export interface TargetInput {
  readonly sessionId?: string | undefined
  readonly path?: string | undefined
}

export class OpenInIde extends Context.Service<
  OpenInIde,
  {
    readonly settings: Effect.Effect<{ readonly application: string; readonly headerButton: boolean }>
    readonly target: (input: TargetInput, caller: ApiCaller) => Effect.Effect<OpenTarget, NoFolder>
    readonly open: (input: TargetInput, caller: ApiCaller) => Effect.Effect<OpenTarget, NoFolder | LaunchFailed>
  }
>()('@dshfiles/open-in-ide/OpenInIde') {
  static readonly layer = Layer.effect(
    OpenInIde,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const apis = yield* HostApis
      const settings = yield* OpenInIdeSettings
      const launcher = yield* Launcher

      /** The thread workspace jj-integration moved the Session into; none when that plugin is absent or did not. */
      const threadWorkspace = (sessionId: string) =>
        Effect.gen(function* () {
          if (!(yield* apis.isServed(jjIntegrationApi))) return null
          return (yield* apis.client(jjIntegrationApi).sessionWorkspace({ sessionId })).path
        }).pipe(Effect.catchCause(() => Effect.succeed(null)))

      const isDirectory = (path: string) =>
        fs.stat(path).pipe(
          Effect.map(info => info.type === 'Directory'),
          Effect.orElseSucceed(() => false),
        )

      const target = Effect.fn('open-in-ide target')(function* (input: TargetInput, caller: ApiCaller) {
        const sessionId = input.sessionId ?? (caller.kind === 'agent' ? caller.sessionId : undefined)
        const fallback = input.path ?? (caller.kind === 'agent' ? caller.cwd : undefined)
        const workspace = sessionId === undefined ? null : yield* threadWorkspace(sessionId)
        const { application } = yield* settings.get
        if (workspace !== null && (yield* isDirectory(workspace))) return { path: workspace, source: 'thread-workspace' as const, application }
        if (fallback === undefined) return yield* new NoFolder({ detail: 'This thread has no folder to open.' })
        if (!(yield* isDirectory(fallback))) return yield* new NoFolder({ detail: `${fallback} is not a folder on this machine.` })
        return { path: fallback, source: 'working-directory' as const, application }
      })

      const open = Effect.fn('open-in-ide open')(function* (input: TargetInput, caller: ApiCaller) {
        const resolved = yield* target(input, caller)
        yield* launcher.open({ application: resolved.application, path: resolved.path })
        yield* Effect.annotateCurrentSpan({ 'open_in_ide.source': resolved.source })
        return resolved
      })

      return OpenInIde.of({
        settings: Effect.map(settings.get, value => ({ application: value.application, headerButton: value.headerButton })),
        target,
        open,
      })
    }),
  )
}
