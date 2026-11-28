import { describe, expect, it } from '@effect/vitest'
import { Effect, Layer } from 'effect'
import { Inhibitor, InhibitorUnavailable, type Inhibited } from './inhibitor.js'
import { KeepAwake } from './keeper.js'

interface Counter {
  starts: number
  stops: number
}

const holdingInhibitor = (counter: Counter) =>
  Layer.succeed(
    Inhibitor,
    Inhibitor.of({
      hold: Effect.sync(() => {
        counter.starts += 1
        return { stop: () => void (counter.stops += 1) } satisfies Inhibited
      }),
    }),
  )

const missingInhibitor = (counter: Counter) =>
  Layer.succeed(
    Inhibitor,
    Inhibitor.of({
      hold: Effect.andThen(
        Effect.sync(() => void (counter.starts += 1)),
        Effect.fail(new InhibitorUnavailable({ tool: 'caffeinate' })),
      ),
    }),
  )

const withKeeper = <A, E>(counter: Counter, hold: (counter: Counter) => Layer.Layer<Inhibitor>, effect: Effect.Effect<A, E, KeepAwake>) =>
  effect.pipe(Effect.provide(KeepAwake.layer.pipe(Layer.provide(hold(counter)))))

describe('keep-awake keeper', () => {
  it.effect('holds one inhibitor for every reason and releases it when none runs', () => {
    const counter: Counter = { starts: 0, stops: 0 }
    return withKeeper(
      counter,
      holdingInhibitor,
      Effect.gen(function* () {
        const keeper = yield* KeepAwake
        yield* keeper.settle(['turn:a'])
        yield* keeper.settle(['turn:a', 'job:j'])
        expect(counter.starts).toBe(1)

        const held = yield* keeper.status
        expect(held.holding).toBe(true)
        expect(held.reasons).toEqual(['job:j', 'turn:a'])
        expect(held.finding).toBeUndefined()

        yield* keeper.settle(['job:j'])
        expect(counter.stops).toBe(0)
        yield* keeper.settle([])
        expect(counter.stops).toBe(1)
        expect((yield* keeper.status).holding).toBe(false)
      }),
    )
  })

  it.effect('records a missing inhibitor once instead of warning on every observation', () => {
    const counter: Counter = { starts: 0, stops: 0 }
    return withKeeper(
      counter,
      missingInhibitor,
      Effect.gen(function* () {
        const keeper = yield* KeepAwake
        yield* keeper.settle(['turn:a'])
        yield* keeper.settle(['turn:a', 'turn:b'])
        const status = yield* keeper.status
        expect(status.holding).toBe(true)
        expect(status.finding?.code).toBe('inhibitor-unavailable')
        expect(status.finding?.message).toContain('caffeinate')
        // The failed hold counts as held, so the next tick does not spawn the missing tool again.
        expect(counter.starts).toBe(1)
        expect((yield* keeper.status).finding).toEqual(status.finding)
      }),
    )
  })

  it.effect('the next busy stretch retries the inhibitor without a second finding', () => {
    const counter: Counter = { starts: 0, stops: 0 }
    return withKeeper(
      counter,
      missingInhibitor,
      Effect.gen(function* () {
        const keeper = yield* KeepAwake
        yield* keeper.settle(['turn:a'])
        const first = yield* keeper.status
        yield* keeper.settle([])
        yield* keeper.settle(['turn:b'])
        const second = yield* keeper.status
        expect(counter.starts).toBe(2)
        expect(second.finding).toEqual(first.finding)
      }),
    )
  })
})
