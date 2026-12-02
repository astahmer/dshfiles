/**
 * Runs the GitHub CLI for the viewer: stdin ignored, no prompt or pager, bounded stdout, a timeout that kills the
 * process, and one `pull request viewer gh <operation>` client span per run. gh keeps the login; nothing here reads,
 * prints or stores a token.
 */
import { Context, Duration, Effect, Layer, PlatformError, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

export const ghOperations = ['search', 'stats', 'detail', 'files', 'branch'] as const
export type GhOperation = (typeof ghOperations)[number]

export const ghFailureReasons = [
  'missing',
  'signed-out',
  'rate-limited',
  'unavailable',
  'not-found',
  'timed-out',
  'too-large',
  'failed',
  'invalid-response',
] as const
export type GhFailureReason = (typeof ghFailureReasons)[number]

const RECOVERY = {
  missing: 'Install the GitHub CLI from https://cli.github.com, then run `gh auth login`.',
  'signed-out': 'Run `gh auth login` in a terminal on the DSH machine, then refresh.',
  'rate-limited': 'GitHub rate-limited this account; wait a few minutes, then refresh.',
  unavailable: 'GitHub did not answer in time; refresh in a moment.',
  'not-found': 'Check the pull request URL, and that `gh auth status` shows an account that can read the repository.',
  'timed-out': 'GitHub took too long to answer; refresh, or open the pull request on GitHub.',
  'too-large': 'The pull request is too large to read here; open it on GitHub.',
  failed: 'Run `gh auth status` in a terminal to check the GitHub CLI, then refresh.',
  'invalid-response': 'Update the GitHub CLI (`gh --version` should be 2.40 or newer), then refresh.',
} satisfies Record<GhFailureReason, string>

export class GhFailed extends Schema.TaggedError<GhFailed>()('GhFailed', {
  operation: Schema.Literals(ghOperations),
  reason: Schema.Literals(ghFailureReasons),
  /** One bounded, token-free line of gh's stderr. */
  detail: Schema.optional(Schema.String),
}) {
  override get message(): string {
    const detail = this.detail === undefined || this.detail.length === 0 ? '' : ` (${this.detail})`
    return `GitHub CLI could not ${OPERATION_VERB[this.operation]}${detail}. ${RECOVERY[this.reason]}`
  }
}

const OPERATION_VERB = {
  search: 'search pull requests',
  stats: 'read pull request sizes',
  detail: 'read the pull request',
  files: 'read the changed files',
  branch: 'find the pull request for this branch',
} satisfies Record<GhOperation, string>

export interface GhCommand {
  readonly operation: GhOperation
  readonly args: readonly string[]
  readonly cwd?: string | undefined
  readonly timeout?: Duration.Input | undefined
  readonly maxStdoutBytes?: number | undefined
  /** Span attributes: identities and counts only. */
  readonly attributes?: Record<string, string | number | boolean> | undefined
}

export interface GhOutput {
  readonly stdout: string
  readonly truncated: boolean
}

const DEFAULT_TIMEOUT = Duration.seconds(30)
const DEFAULT_MAX_STDOUT = 8 * 1024 * 1024
const MAX_STDERR = 16 * 1024
const NON_INTERACTIVE = { GH_PROMPT_DISABLED: '1', GH_PAGER: 'cat', NO_COLOR: '1', GH_NO_UPDATE_NOTIFIER: '1' }

const collectBounded = <E>(stream: Stream.Stream<Uint8Array, E>, maxBytes: number) =>
  Stream.runFold(
    stream,
    () => ({ chunks: new Array<Uint8Array>(), bytes: 0, truncated: false }),
    (state, chunk) => {
      const room = maxBytes - state.bytes
      if (room <= 0) return chunk.byteLength === 0 ? state : { ...state, truncated: true }
      const kept = chunk.byteLength > room ? chunk.subarray(0, room) : chunk
      state.chunks.push(kept)
      return { chunks: state.chunks, bytes: state.bytes + kept.byteLength, truncated: state.truncated || kept !== chunk }
    },
  ).pipe(
    Effect.map(state => {
      const joined = new Uint8Array(state.bytes)
      let offset = 0
      for (const chunk of state.chunks) {
        joined.set(chunk, offset)
        offset += chunk.byteLength
      }
      return { text: new TextDecoder().decode(joined), truncated: state.truncated }
    }),
  )

/** Whether a spawn failure means the executable is absent: the platform's `NotFound`, or an ENOENT in its message. */
const isMissingExecutable = (error: PlatformError.PlatformError): boolean =>
  error.reason._tag === 'NotFound' || /ENOENT|not ?found|no such file/iu.test(error.message)

export class GhModel {
  /** The last two non-empty stderr lines, tokens redacted, at most 240 characters. */
  static summarize(stderr: string): string {
    return stderr
      .split('\n')
      .map(line => line.trim())
      .filter(line => line.length > 0)
      .slice(-2)
      .join(' ')
      .replace(/gh[opsu]_[A-Za-z0-9]{20,}/gu, '<redacted>')
      .replace(/github_pat_[A-Za-z0-9_]{20,}/gu, '<redacted>')
      .slice(0, 240)
  }

  /** What a non-zero exit means, from gh's exit code and stderr. */
  static classify(exitCode: number, stderr: string): GhFailureReason {
    const text = stderr.toLowerCase()
    if (exitCode === 4 || text.includes('gh auth login') || text.includes('authentication required')) return 'signed-out'
    if (text.includes('rate limit') || text.includes('abuse detection') || text.includes('secondary rate')) return 'rate-limited'
    if (/http 50[234]|bad gateway|gateway time|timeout|timed out/u.test(text)) return 'unavailable'
    if (text.includes('too large') || text.includes('http 406') || text.includes('too_large')) return 'too-large'
    if (text.includes('could not resolve to') || text.includes('http 404') || text.includes('not found')) return 'not-found'
    return 'failed'
  }
}

/** The span name of one gh run: `pull request viewer gh <operation>`. */
export const ghSpanName = (operation: GhOperation): string => `pull request viewer gh ${operation}`

export class Gh extends Context.Service<
  Gh,
  {
    /** Stdout on exit 0; any other exit, a spawn failure or a timeout fails with {@link GhFailed}. */
    readonly run: (command: GhCommand) => Effect.Effect<GhOutput, GhFailed>
  }
>()('@dshfiles/pull-request-viewer/Gh') {
  static readonly make = (options: { readonly executable?: string } = {}) =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const executable = options.executable ?? 'gh'
      const run = (command: GhCommand): Effect.Effect<GhOutput, GhFailed> =>
        Effect.gen(function* () {
          const handle = yield* spawner
            .spawn(
              ChildProcess.make(executable, command.args, {
                ...(command.cwd !== undefined && command.cwd.length > 0 && { cwd: command.cwd }),
                stdin: 'ignore',
                forceKillAfter: Duration.seconds(1),
                extendEnv: true,
                env: NON_INTERACTIVE,
              }),
            )
            .pipe(
              Effect.mapError(
                error =>
                  new GhFailed({ operation: command.operation, reason: isMissingExecutable(error) ? 'missing' : 'failed', detail: 'gh could not start' }),
              ),
            )
          const [stdout, stderr, exitCode] = yield* Effect.all(
            [collectBounded(handle.stdout, command.maxStdoutBytes ?? DEFAULT_MAX_STDOUT), collectBounded(handle.stderr, MAX_STDERR), handle.exitCode],
            { concurrency: 'unbounded' },
          ).pipe(Effect.mapError(() => new GhFailed({ operation: command.operation, reason: 'failed', detail: 'gh output could not be read' })))
          yield* Effect.annotateCurrentSpan({ 'process.exit.code': exitCode, 'gh.stdout.truncated': stdout.truncated })
          if (exitCode !== 0)
            return yield* new GhFailed({
              operation: command.operation,
              reason: GhModel.classify(exitCode, stderr.text),
              detail: GhModel.summarize(stderr.text),
            })
          return { stdout: stdout.text, truncated: stdout.truncated }
        }).pipe(
          Effect.scoped,
          Effect.timeoutOrElse({
            duration: Duration.fromInputUnsafe(command.timeout ?? DEFAULT_TIMEOUT),
            orElse: () => Effect.fail(new GhFailed({ operation: command.operation, reason: 'timed-out' })),
          }),
          Effect.withSpan(ghSpanName(command.operation), {
            kind: 'client',
            attributes: { 'dshx.plugin.package': '@dshfiles/pull-request-viewer', ...command.attributes },
          }),
        )
      return Gh.of({ run })
    })

  static readonly layer = Layer.effect(Gh, Gh.make())
}
