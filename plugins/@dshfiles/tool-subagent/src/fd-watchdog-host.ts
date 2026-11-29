/**
 * The watchdog's Host edge: one timer, one reading, one notice per pressure
 * episode, delivered to the user's own (root) threads through the sessions API.
 *
 * The notice is a plugin message, so it lands in the thread's log like any
 * other message and costs no model call unless the thread runs a turn anyway —
 * `wake` decides whether an idle thread is started for it. Nothing is killed:
 * the notice names the holders and the user decides.
 */

import type { Context } from '@deepseek-ai/cordis'
import { delegationDepthOf } from '@deepseek-ai/dsh-subagent'
import { createHostApiClient } from '@dshfiles/dshx/host'
import { sessionsApi } from '@dshfiles/session-controller/sessions-api'
import { Effect, Fiber } from 'effect'
import { homedir } from 'node:os'
import { FileHolders } from './fd-holders.ts'
import { FdWatchdog, type FdWatchdogRow } from './fd-watchdog.ts'
import { HostPressure } from './pressure.ts'

/** This plugin owns the notice it posts, so the thread records who said it. */
const SENDER = '@dshfiles/tool-subagent'

/**
 * Install the fd watchdog for as long as this fiber lives.
 * @param ctx - context that owns the timer and the sessions client.
 * @param row - the `fdWatchdog` config row; omitted fields take the defaults.
 */
export const installFdWatchdog = (ctx: Context, row: FdWatchdogRow | undefined): void => {
  const resolved = FdWatchdog.resolve(row)
  if (!resolved.enabled) return
  const sessions = createHostApiClient(ctx, sessionsApi, SENDER)
  let latched = false
  let running = false

  const tick = async (): Promise<void> => {
    // A slow listing must never stack ticks: one pass at a time.
    if (running) return
    running = true
    try {
      const pressure = await HostPressure.read()
      if (pressure === undefined) return
      const decision = FdWatchdog.decide({ ...pressure, row: resolved, latched })
      latched = decision.latched
      if (!decision.notify) return
      const leads = ctx.agents.list().filter(agent => delegationDepthOf(agent) === 0)
      if (leads.length === 0) {
        ctx.logger.info('fd watchdog: host is above its open-file limit but no user thread is live to tell')
        return
      }
      const holders = await FileHolders.top(resolved.topProcesses)
      const text = FdWatchdog.notice({ ...pressure, row: resolved, holders, home: homedir() })
      for (const agent of leads) {
        try {
          await sessions.message({ sessionId: String(agent.id), text, target: 'next-turn', wake: resolved.wake })
        } catch (error) {
          ctx.logger.warn(`fd watchdog: could not tell thread ${String(agent.id)}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    } catch (error) {
      ctx.logger.warn(`fd watchdog: reading the host failed: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      running = false
    }
  }

  // Host scheduling runs on Effect's clock in a fiber this fiber owns, never a global timer.
  const beat: Effect.Effect<void> = Effect.forever(
    Effect.gen(function* () {
      yield* Effect.sleep(resolved.intervalMs)
      yield* Effect.promise(async () => tick())
    }),
  )
  ctx.effect(() => {
    const fiber = Effect.runFork(beat)
    return () => {
      Effect.runSync(Fiber.interrupt(fiber))
    }
  })
}
