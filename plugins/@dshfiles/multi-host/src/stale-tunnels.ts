import { Cause, Effect, Layer } from 'effect'
import { TunnelLedger } from './tunnel-ledger.js'

/**
 * Stop the ssh forwards a previous DSH left behind, so a runtime's pinned loopback origin is free again after a
 * restart. Only recorded tunnels whose owner DSH is gone are stopped, and only after their own command line still
 * shows that forward. A failed sweep is logged: it never blocks the plugin from starting.
 */
export const staleTunnelSweep = Layer.effectDiscard(
  Effect.gen(function* () {
    const ledger = yield* TunnelLedger
    const result = yield* ledger.sweep.pipe(
      Effect.catchCause(cause =>
        Effect.logWarning('multi-host: the stale tunnel sweep failed', Cause.pretty(cause)).pipe(Effect.as({ killed: 0, dropped: 0, kept: 0 })),
      ),
    )
    if (result.killed > 0) yield* Effect.logInfo(`multi-host: stopped ${result.killed} ssh tunnel(s) left by a previous DSH`)
  }),
)
