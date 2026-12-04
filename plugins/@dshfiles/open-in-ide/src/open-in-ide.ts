import type {} from '@deepseek-ai/dsh-api-session-controller'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ApiCaller } from '@dshfiles/dshx/api'
import { HostContext, hostService } from '@dshfiles/dshx/effect'
import { HostApis } from '@dshfiles/dshx/effect/host-apis'
import { jjIntegrationApi } from '@dshfiles/jj-integration/api'
import { multiHostApi } from '@dshfiles/multi-host/api'
import { Context, Duration, Effect, FileSystem, Layer, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import type { OpenTarget, TargetSource } from './api.js'
import { GatewayBackendMissing, GatewayBackends, GatewayUserUnknown, gatewayLink, HostMachine, projectPathFor } from './gateway.js'
import { OpenInIdeSettings } from './settings.js'

const LAUNCH_TIMEOUT = Duration.seconds(15)
/** The macOS launcher by absolute path: `open` found on PATH may be another program, on Linux above all. */
const MACOS_OPEN = '/usr/bin/open'

/** Nothing to open: each detail says what to change. */
export class NoFolder extends Schema.TaggedError<NoFolder>()('NoFolder', { detail: Schema.String }, { dshxWireCode: 'no-folder' }) {
  override get message(): string {
    return this.detail
  }
}

/** A mirrored thread: its folder lives on the runtime that owns it, not on this Host. */
export class RemoteThread extends Schema.TaggedError<RemoteThread>()(
  'RemoteThread',
  { sessionId: Schema.String, runtimeId: Schema.String },
  { dshxWireCode: 'remote-thread' },
) {
  override get message(): string {
    return `This thread runs on another host (${this.runtimeId}), so its folder is not on this machine and nothing was opened here. Open that host's DSH from the remote-host link in the thread header and use Open in there.`
  }
}

/** Where a thread works could not be read; opening another folder instead would be a guess. */
export class LookupFailed extends Schema.TaggedError<LookupFailed>()(
  'LookupFailed',
  { sessionId: Schema.String, detail: Schema.String, cause: Schema.optional(Schema.Defect()) },
  { dshxWireCode: 'lookup-failed' },
) {
  override get message(): string {
    return `Could not read where thread ${this.sessionId} works (${this.detail}), so nothing was opened. Try again; if it keeps failing, check that the plugin named is active in Settings › Plugins.`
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

export class UnsupportedHost extends Schema.TaggedError<UnsupportedHost>()(
  'UnsupportedHost',
  { platform: Schema.String, path: Schema.String },
  { dshxWireCode: 'unsupported-host' },
) {
  override get message(): string {
    return `Opening with /usr/bin/open needs a macOS Host, and this DSH Host runs on ${this.platform}. Set launch to gateway (or auto) in Settings › dshfiles-open-in-ide to get a JetBrains Gateway link that opens ${this.path} over SSH from your computer, open it in your IDE yourself, or hide the button there.`
  }
}

/** Starts an application on a folder; tests replace it so nothing launches. */
export class Launcher extends Context.Service<
  Launcher,
  { readonly open: (input: { readonly application: string; readonly path: string }) => Effect.Effect<void, LaunchFailed | UnsupportedHost> }
>()('@dshfiles/open-in-ide/Launcher') {
  /**
   * `/usr/bin/open -a <application> <path>` on a macOS Host: a JetBrains IDE that already shows the folder focuses that
   * window. Any other Host platform is refused before anything is spawned.
   */
  static readonly system = (platform: string = process.platform) =>
    Layer.effect(
      Launcher,
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        return Launcher.of({
          open: input =>
            Effect.gen(function* () {
              if (platform !== 'darwin') return yield* new UnsupportedHost({ platform, path: input.path })
              const handle = yield* spawner.spawn(
                ChildProcess.make(MACOS_OPEN, ['-a', input.application, input.path], { stdin: 'ignore', forceKillAfter: Duration.seconds(1) }),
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
                Effect.fail(new LaunchFailed({ application: input.application, detail: '/usr/bin/open could not be started', cause })),
              ),
              Effect.withSpan('open-in-ide launch', { kind: 'client', attributes: { 'open_in_ide.application': input.application } }),
            ),
        })
      }),
    )
}

export type ThreadOwner = { readonly kind: 'this-host' } | { readonly kind: 'remote'; readonly runtimeId: string }

/** What this Host knows about a thread: who runs it, the folder it was started in and the thread workspace it moved into. */
export class Threads extends Context.Service<
  Threads,
  {
    /** This Host for its own threads; the owning runtime for a thread multi-host mirrors here. */
    readonly owner: (sessionId: string) => Effect.Effect<ThreadOwner, LookupFailed>
    /** The thread's working directory; null when this Host has no such thread. */
    readonly workingDirectory: (sessionId: string) => Effect.Effect<string | null, LookupFailed>
    /** The thread workspace it moved into with jj_thread_isolate; null when it did not, or jj-integration is not loaded. */
    readonly workspace: (sessionId: string) => Effect.Effect<string | null, LookupFailed>
  }
>()('@dshfiles/open-in-ide/Threads') {
  static readonly host = Layer.effect(
    Threads,
    Effect.gen(function* () {
      const apis = yield* HostApis
      const host = yield* HostContext
      const failed = (sessionId: string, detail: string) => (cause: unknown) => new LookupFailed({ sessionId, detail, cause })
      return Threads.of({
        owner: sessionId =>
          Effect.gen(function* () {
            if (!(yield* apis.isServed(multiHostApi))) return { kind: 'this-host' as const }
            const result = yield* apis
              .client(multiHostApi)
              .sessionRuntime({ sessionId: SessionId(sessionId) })
              .pipe(Effect.mapError(failed(sessionId, 'multi-host did not answer')))
            if (!result.ok) return yield* new LookupFailed({ sessionId, detail: `multi-host: ${result.message}` })
            return result.runtimeId === null ? { kind: 'this-host' as const } : { kind: 'remote' as const, runtimeId: result.runtimeId }
          }).pipe(Effect.withSpan('open-in-ide thread owner')),
        workingDirectory: sessionId =>
          Effect.gen(function* () {
            const controller = yield* hostService('sessionController').pipe(
              Effect.provideService(HostContext, host),
              Effect.mapError(failed(sessionId, 'the Session controller is not loaded')),
            )
            const listed = yield* Effect.tryPromise({
              try: signal => controller.list({}, signal),
              catch: failed(sessionId, 'the Session controller did not list threads'),
            })
            const cwd = listed.items.find(item => item.sessionId === sessionId)?.cwd
            return cwd === undefined || cwd === null || cwd.length === 0 ? null : cwd
          }).pipe(Effect.withSpan('open-in-ide thread folder')),
        workspace: sessionId =>
          Effect.gen(function* () {
            if (!(yield* apis.isServed(jjIntegrationApi))) return null
            const found = yield* apis
              .client(jjIntegrationApi)
              .sessionWorkspace({ sessionId })
              .pipe(Effect.mapError(failed(sessionId, 'jj-integration did not answer')))
            return found.path
          }).pipe(Effect.withSpan('open-in-ide thread workspace')),
      })
    }),
  )
}

export interface TargetInput {
  readonly sessionId?: string | undefined
  readonly path?: string | undefined
}

export interface ResolvedFolder {
  readonly path: string
  readonly source: TargetSource
}

/**
 * The folder one thread works in, read for that thread only: its thread workspace when it moved into one, else its own
 * working directory. A failed read, a vanished thread workspace or a mirrored thread is refused, never redirected to
 * another folder.
 */
export class ThreadFolder extends Context.Service<
  ThreadFolder,
  { readonly resolve: (input: TargetInput, caller: ApiCaller) => Effect.Effect<ResolvedFolder, NoFolder | RemoteThread | LookupFailed> }
>()('@dshfiles/open-in-ide/ThreadFolder') {
  static readonly layer = Layer.effect(
    ThreadFolder,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const threads = yield* Threads

      const isDirectory = (path: string) =>
        fs.stat(path).pipe(
          Effect.map(info => info.type === 'Directory'),
          Effect.orElseSucceed(() => false),
        )

      const resolve = Effect.fn('open-in-ide resolve')(function* (input: TargetInput, caller: ApiCaller) {
        if (input.sessionId !== undefined && input.path !== undefined)
          return yield* new NoFolder({ detail: 'Pass either a thread (sessionId) or a folder (path), not both.' })
        // An explicit folder wins over the calling agent's own thread: the agent asked for that folder.
        if (input.path !== undefined) {
          if (!(yield* isDirectory(input.path))) return yield* new NoFolder({ detail: `${input.path} is not a folder on this machine. Check the path.` })
          return { path: input.path, source: 'folder' as const }
        }
        const ownSessionId = caller.kind === 'agent' ? caller.sessionId : undefined
        const sessionId = input.sessionId ?? ownSessionId
        if (sessionId === undefined) return yield* new NoFolder({ detail: 'Name the thread (sessionId) or the folder (path) to open.' })

        const owner = yield* threads.owner(sessionId)
        if (owner.kind === 'remote') return yield* new RemoteThread({ sessionId, runtimeId: owner.runtimeId })

        const workspace = yield* threads.workspace(sessionId)
        if (workspace !== null) {
          if (yield* isDirectory(workspace)) return { path: workspace, source: 'thread-workspace' as const }
          return yield* new NoFolder({
            detail: `The thread workspace ${workspace} no longer exists, so nothing was opened. Ask the thread's agent to run jj_thread_isolate again, then open it.`,
          })
        }

        // The caller's own folder answers only for the caller's own thread; any other thread is read for itself.
        const own = sessionId === ownSessionId && caller.kind === 'agent' && caller.cwd !== undefined && caller.cwd.length > 0
        const cwd = own ? caller.cwd : yield* threads.workingDirectory(sessionId)
        if (cwd === null || cwd === undefined)
          return yield* new NoFolder({ detail: `This Host has no thread ${sessionId}. Check the thread id, or open the thread on the host that runs it.` })
        if (!(yield* isDirectory(cwd)))
          return yield* new NoFolder({
            detail: `${cwd}, the folder this thread works in, is not a folder on this machine any more. Restore it, or start the thread again in an existing folder.`,
          })
        return { path: cwd, source: 'working-directory' as const }
      })

      return ThreadFolder.of({ resolve })
    }),
  )
}

export class OpenInIde extends Context.Service<
  OpenInIde,
  {
    readonly settings: Effect.Effect<{ readonly application: string; readonly headerButton: boolean }>
    readonly target: (input: TargetInput, caller: ApiCaller) => Effect.Effect<OpenTarget, NoFolder | RemoteThread | LookupFailed>
    readonly open: (
      input: TargetInput,
      caller: ApiCaller,
    ) => Effect.Effect<OpenTarget, NoFolder | RemoteThread | LookupFailed | LaunchFailed | UnsupportedHost | GatewayBackendMissing | GatewayUserUnknown>
  }
>()('@dshfiles/open-in-ide/OpenInIde') {
  static readonly layer = Layer.effect(
    OpenInIde,
    Effect.gen(function* () {
      const folders = yield* ThreadFolder
      const settings = yield* OpenInIdeSettings
      const launcher = yield* Launcher
      const machine = yield* HostMachine
      const backends = yield* GatewayBackends
      const fs = yield* FileSystem.FileSystem

      const target = Effect.fn('open-in-ide target')(function* (input: TargetInput, caller: ApiCaller) {
        const resolved = yield* folders.resolve(input, caller)
        const { application } = yield* settings.get
        return { ...resolved, application }
      })

      const open = Effect.fn('open-in-ide open')(function* (input: TargetInput, caller: ApiCaller) {
        const resolved = yield* target(input, caller)
        const current = yield* settings.get
        // Settings apply live: the mode is read on every open.
        const launch = current.launch === 'gateway' || (current.launch === 'auto' && machine.platform !== 'darwin') ? 'gateway' : 'open'
        yield* Effect.annotateCurrentSpan({ 'open_in_ide.source': resolved.source, 'open_in_ide.launch': launch })
        if (launch === 'open') {
          yield* launcher.open({ application: resolved.application, path: resolved.path })
          return resolved
        }
        // Nothing is spawned: the browser opens the link on the user's computer and Gateway connects back over SSH.
        const user = current.sshUser.trim() || machine.user
        if (user === null) return yield* new GatewayUserUnknown()
        const idePath = yield* backends.find({ application: resolved.application, idePath: current.idePath })
        const projectPath = yield* projectPathFor(resolved.path).pipe(Effect.provideService(FileSystem.FileSystem, fs))
        const link = gatewayLink({
          idePath,
          projectPath,
          host: current.sshHost.trim() || machine.hostname,
          port: current.sshPort,
          user,
        })
        return { ...resolved, link }
      })

      return OpenInIde.of({
        settings: Effect.map(settings.get, value => ({ application: value.application, headerButton: value.headerButton })),
        target,
        open,
      })
    }),
  )
}
