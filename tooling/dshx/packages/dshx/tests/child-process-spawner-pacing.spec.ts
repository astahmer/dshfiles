import type { Context as CordisContext } from '@deepseek-ai/cordis'
import type { SubprocessHandle } from '@deepseek-ai/dsh-subprocess'
import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { layer } from '../src/effect/child-process-spawner.js'
import { HostContext } from '../src/effect/host-context.js'

describe('DSH child process spawner', () => {
  it.live('lets the event loop turn between two process starts, even when the callers resume together', () =>
    Effect.gen(function* () {
      // Each start records whether an immediate queued at the previous start has run since: a fork back to back with
      // the previous one blocks the Host for both.
      const turnedSincePrevious: boolean[] = []
      let turned = true
      const handle: SubprocessHandle = {
        done: Promise.resolve({ exitCode: 0, signal: null }),
        terminate: () => undefined,
        waitForExit: () => Promise.resolve(),
      } as unknown as SubprocessHandle
      const subprocess = {
        resolveExecutable: (name: string) => Promise.resolve(`/bin/${name}`),
        spawn: () => {
          turnedSincePrevious.push(turned)
          turned = false
          setImmediate(() => {
            turned = true
          })
          return handle
        },
      }
      const ctx = { get: (name: string) => (name === 'subprocess' ? subprocess : undefined) } as unknown as CordisContext
      yield* Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        yield* Effect.forEach(
          Array.from({ length: 6 }, (_, index) => index),
          () => Effect.scoped(Effect.flatMap(spawner.spawn(ChildProcess.make('/bin/true', [], { stdin: 'ignore' })), process => process.exitCode)),
          { concurrency: 'unbounded', discard: true },
        )
      }).pipe(Effect.provide(layer), Effect.provide(HostContext.layer({ ctx, packageId: 'test' })))
      expect(turnedSincePrevious).toEqual([true, true, true, true, true, true])
    }),
  )
})
