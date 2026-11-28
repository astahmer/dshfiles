import { Context, Effect, Layer, Option, Ref, Schema } from 'effect'
import { emptyHeld, settleHeld } from './holder.js'
import { Inhibitor, type Inhibited, type InhibitorUnavailable } from './inhibitor.js'

/** Why the inhibitor is not held, reported once instead of warned about on every tick. */
export const keepAwakeFindingSchema = Schema.Struct({
  code: Schema.Literal('inhibitor-unavailable'),
  message: Schema.String,
})

export const keepAwakeStatusSchema = Schema.Struct({
  holding: Schema.Boolean,
  reasons: Schema.Array(Schema.String),
  finding: Schema.optional(keepAwakeFindingSchema),
})

export type KeepAwakeStatus = typeof keepAwakeStatusSchema.Type
export type KeepAwakeFinding = typeof keepAwakeFindingSchema.Type

/**
 * The finding is a doctor-style fact, not a warning stream: a Host whose tool is
 * missing records it once, keeps answering it from status, and never logs it
 * again for the same process.
 */
export const findingFor = (error: InhibitorUnavailable): KeepAwakeFinding => ({
  code: 'inhibitor-unavailable',
  message: error.message + ' Install it, or disable the keep-awake setting (dshfiles-keep-awake). Until then this Host may sleep while an agent runs.',
})

export class KeepAwake extends Context.Service<
  KeepAwake,
  {
    /** Settle the inhibitor on the current reasons: start on the first, stop when none is left. */
    readonly settle: (reasons: readonly string[]) => Effect.Effect<void>
    readonly status: Effect.Effect<KeepAwakeStatus>
  }
>()('@dshfiles/keep-awake/KeepAwake') {
  static readonly layer = Layer.effect(
    KeepAwake,
    Effect.gen(function* () {
      const inhibitor = yield* Inhibitor
      const state = yield* Ref.make(emptyHeld)
      const held = yield* Ref.make(Option.none<Inhibited>())
      const finding = yield* Ref.make(Option.none<KeepAwakeFinding>())

      const stop = Effect.gen(function* () {
        const current = yield* Ref.getAndSet(held, Option.none())
        if (Option.isSome(current)) current.value.stop()
      })

      const record = Effect.fn('keep-awake record finding')(function* (error: InhibitorUnavailable) {
        const previous = yield* Ref.get(finding)
        if (Option.isSome(previous)) return
        const next = findingFor(error)
        yield* Ref.set(finding, Option.some(next))
        yield* Effect.logWarning('keep-awake: ' + next.message)
      })

      const start = Effect.gen(function* () {
        const started = yield* inhibitor.hold.pipe(Effect.catchTag('InhibitorUnavailable', error => Effect.andThen(record(error), Effect.succeed(null))))
        if (started !== null) yield* Ref.set(held, Option.some(started))
      })

      const settle = Effect.fn('keep-awake settle')(function* (reasons: readonly string[]) {
        const step = settleHeld({ state: yield* Ref.get(state), reasons })
        yield* Ref.set(state, step.state)
        if (step.transition === 'start') yield* start
        if (step.transition === 'stop') yield* stop
      })

      const status = Effect.map(
        Effect.all([Ref.get(state), Ref.get(finding)], { concurrency: 'unbounded' }),
        ([current, recorded]) =>
          ({
            holding: current.holding,
            reasons: [...current.reasons].sort(),
            ...(Option.isSome(recorded) && { finding: recorded.value }),
          }) satisfies KeepAwakeStatus,
      )

      return KeepAwake.of({ settle, status })
    }),
  )
}
