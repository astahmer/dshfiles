import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Duration, Effect, Schema, Stream } from 'effect'
import { pullsSchema, runsSchema } from './model.js'

export class TimelineReadFailed extends Schema.TaggedError<TimelineReadFailed>()('TimelineReadFailed', { message: Schema.String }) {}
const textOf = <E>(stream: Stream.Stream<Uint8Array, E>) =>
  stream.pipe(
    Stream.decodeText(),
    Stream.runFold(
      () => '',
      (text, chunk) => (text + chunk).slice(0, 2_000_000),
    ),
  )
/** Constant executable and read-only endpoints; repository has already passed the public API schema. */
export const readGitHub = Effect.fn('delivery timeline github read')(function* (repository: string) {
  yield* Schema.decodeUnknownEffect(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u)))(repository)
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const get = (endpoint: string) =>
    Effect.scoped(
      Effect.gen(function* () {
        const process = yield* spawner.spawn(
          ChildProcess.make('gh', ['api', '--hostname', 'github.com', '--method', 'GET', endpoint], { stdin: 'ignore', forceKillAfter: Duration.seconds(1) }),
        )
        const [text, code] = yield* Effect.all([textOf(process.stdout), process.exitCode, textOf(process.stderr)], { concurrency: 'unbounded' })
        if (code !== 0)
          return yield* new TimelineReadFailed({
            message: 'GitHub read failed. Run gh auth status on the Host, check repository access and GitHub rate limits, then retry.',
          })
        return yield* Effect.try({
          try: () => JSON.parse(text) as unknown,
          catch: () => new TimelineReadFailed({ message: 'GitHub returned invalid or oversized data. Retry with a smaller repository.' }),
        })
      }),
    ).pipe(
      Effect.timeout(Duration.seconds(25)),
      Effect.mapError(
        () =>
          new TimelineReadFailed({
            message: 'GitHub read unavailable. Install gh on the Host, run gh auth status, check repository access/rate limits, then retry.',
          }),
      ),
    )
  const pulls = yield* get(`repos/${repository}/pulls?state=open&sort=updated&per_page=30`).pipe(Effect.flatMap(Schema.decodeUnknownEffect(pullsSchema)))
  const runs = yield* get(`repos/${repository}/actions/runs?per_page=100`).pipe(Effect.flatMap(Schema.decodeUnknownEffect(runsSchema)))
  return { pulls, runs }
})
