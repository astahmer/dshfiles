import { NodeServices } from '@effect/platform-node'
import { it as effectIt } from '@effect/vitest'
import { Deferred, Duration, Effect, Fiber, Layer, Tracer } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { TestClock } from 'effect/testing'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readGitHub } from '../src/github.js'

const recordSpans = () => {
  const spans: Tracer.NativeSpan[] = []
  return {
    spans,
    tracer: Tracer.make({
      span: options => {
        const span = new Tracer.NativeSpan(options)
        spans.push(span)
        return span
      },
    }),
  }
}
it('records one delivery timeline github read span and only bounded read commands', async () => {
  const recorder = recordSpans()
  const commands: string[] = []
  let count = 0
  const fake = Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.gen(function* () {
      const real = yield* ChildProcessSpawner.ChildProcessSpawner
      return ChildProcessSpawner.make(command => {
        if (command._tag === 'StandardCommand') commands.push(command.args.join(' '))
        const data =
          count++ === 0
            ? []
            : {
                total_count: 1,
                workflow_runs: [
                  {
                    id: 3,
                    workflow_id: 2,
                    run_attempt: 4,
                    name: 'CI',
                    html_url: 'https://github.com/acme/app/actions/runs/3',
                    head_sha: 'head',
                    status: 'completed',
                    conclusion: 'success',
                    created_at: '2026-11-01T10:00:00Z',
                    updated_at: '2026-11-03T11:00:00Z',
                    run_started_at: '2026-11-03T10:00:00Z',
                    pull_requests: [],
                  },
                ],
              }
        return real.spawn(ChildProcess.make(process.execPath, ['-e', `process.stdout.write(${JSON.stringify(JSON.stringify(data))})`]))
      })
    }),
  ).pipe(Layer.provide(NodeServices.layer))
  const result = await Effect.runPromise(readGitHub('acme/app').pipe(Effect.provide(fake), effect => Effect.withTracer(effect, recorder.tracer)))
  expect(result.pulls).toEqual([])
  expect(commands).toHaveLength(2)
  expect(commands.join(' ')).toContain('GET')
  expect(commands.join(' ')).toContain('per_page=100')
  expect(commands.every(command => command.includes('--jq'))).toBe(true)
  for (const field of ['total_count', 'workflow_id', 'run_attempt', 'run_started_at', 'updated_at', 'pull_requests']) expect(commands[1]).toContain(field)
  expect(result.runs.workflow_runs[0]).toMatchObject({ run_attempt: 4, run_started_at: '2026-11-03T10:00:00Z', updated_at: '2026-11-03T11:00:00Z' })
  expect(recorder.spans.map(span => span.name)).toEqual(['delivery timeline github read'])
})

it.each([
  ['invalid', "process.stdout.write('{invalid')"],
  ['oversized', "process.stdout.write(' '.repeat(2_000_001) + '[]')"],
])('refuses %s projected data with recovery rather than exposing the payload', async (_name, script) => {
  const fake = Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.gen(function* () {
      const real = yield* ChildProcessSpawner.ChildProcessSpawner
      return ChildProcessSpawner.make(() => real.spawn(ChildProcess.make(process.execPath, ['-e', script])))
    }),
  ).pipe(Layer.provide(NodeServices.layer))
  await expect(Effect.runPromise(readGitHub('acme/app').pipe(Effect.provide(fake)))).rejects.toMatchObject({
    _tag: 'TimelineReadFailed',
    message: 'GitHub PR data is invalid or oversized. Check repository access and retry.',
  })
})

const withCommand = (command: ChildProcess.Command) =>
  Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.map(ChildProcessSpawner.ChildProcessSpawner, real => ChildProcessSpawner.make(() => real.spawn(command))),
  ).pipe(Layer.provide(NodeServices.layer))

const unavailable = {
  _tag: 'TimelineReadFailed',
  message: 'GitHub read unavailable. Install gh on the Host, run gh auth status, check repository access/rate limits, then retry.',
}

it('preserves the nonzero-exit recovery message without exposing stderr', async () => {
  const fake = withCommand(ChildProcess.make(process.execPath, ['-e', "process.stderr.write('synthetic sensitive stderr'); process.exitCode = 7"]))
  await expect(Effect.runPromise(readGitHub('acme/app').pipe(Effect.provide(fake)))).rejects.toMatchObject({
    _tag: 'TimelineReadFailed',
    message: 'GitHub read failed. Run gh auth status on the Host, check repository access and GitHub rate limits, then retry.',
  })
})

it('reports unavailable without exposing the missing executable path', async () => {
  const root = await mkdtemp(join(tmpdir(), 'delivery-timeline-'))
  try {
    const fake = withCommand(ChildProcess.make(join(root, 'missing-gh')))
    await expect(Effect.runPromise(readGitHub('acme/app').pipe(Effect.provide(fake)))).rejects.toMatchObject(unavailable)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

effectIt.effect('reports unavailable on timeout and releases the scoped command', () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>()
    let released = false
    const spawn = Effect.acquireRelease(Deferred.succeed(started, undefined), () => Effect.sync(() => void (released = true))).pipe(
      Effect.andThen(Effect.never),
    )
    const fake = Layer.succeed(
      ChildProcessSpawner.ChildProcessSpawner,
      ChildProcessSpawner.make(() => spawn),
    )
    const fiber = yield* Effect.forkChild(readGitHub('acme/app').pipe(Effect.provide(fake), Effect.flip))
    yield* Deferred.await(started)
    yield* TestClock.adjust(Duration.seconds(25))
    expect(yield* Fiber.join(fiber)).toMatchObject(unavailable)
    expect(released).toBe(true)
  }),
)
