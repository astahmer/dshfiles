import { NodeServices } from '@effect/platform-node'
import { Effect, Layer, Tracer } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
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
        const data = count++ === 0 ? [] : { total_count: 0, workflow_runs: [] }
        return real.spawn(ChildProcess.make(process.execPath, ['-e', `process.stdout.write(${JSON.stringify(JSON.stringify(data))})`]))
      })
    }),
  ).pipe(Layer.provide(NodeServices.layer))
  const result = await Effect.runPromise(readGitHub('acme/app').pipe(Effect.provide(fake), effect => Effect.withTracer(effect, recorder.tracer)))
  expect(result.pulls).toEqual([])
  expect(commands).toHaveLength(2)
  expect(commands.join(' ')).toContain('GET')
  expect(commands.join(' ')).toContain('per_page=100')
  expect(recorder.spans.map(span => span.name)).toEqual(['delivery timeline github read'])
})
