import { DshxPlugin } from '@dshfiles/dshx/effect'
import { Clock, Context, Duration, Effect, Layer, Queue, Ref } from 'effect'
import { AgentInboxes } from './agent-inbox.js'
import { EventSessions } from './delivery-sessions.js'
import { McpEventsSettingsService } from './settings.js'
import { Receiver } from './receiver.js'
import { batchesOf, renderBatch } from './render.js'
import { EventStore, type PendingDelivery, RouteKeys } from './store.js'

/** Bursts arriving within this window share one thread message. */
const BATCH_WINDOW = Duration.millis(1500)
/** Undelivered events are retried at least this often, after a Host restart too. */
const RETRY_TICK = Duration.seconds(30)
const MAX_BACKOFF_MS = 5 * 60_000

type Backoff = { readonly attempts: number; readonly until: number; readonly lastError: string }

/**
 * Hands stored events to their threads. Events reach a running turn at its next step and wake an idle thread; one
 * message carries a batch. An event is removed from storage only after the thread accepted its message.
 */
export class Deliverer extends Context.Service<
  Deliverer,
  {
    readonly flush: Effect.Effect<void>
    readonly backoff: Effect.Effect<ReadonlyMap<string, Backoff>>
  }
>()('@dshfiles/mcp-events/Deliverer') {
  static readonly layer = Layer.effect(
    Deliverer,
    Effect.gen(function* () {
      const store = yield* EventStore
      const sessions = yield* EventSessions
      const receiver = yield* Receiver
      const backoff = yield* Ref.make<ReadonlyMap<string, Backoff>>(new Map())

      const inboxes = yield* AgentInboxes
      const settingsService = yield* McpEventsSettingsService

      /**
       * Where a pending event goes: its thread, or for an agent-owned route the agent's inbox or per-key thread. Grouping
       * by this key keeps one message per destination per burst.
       */
      const destinationOf = (entry: PendingDelivery): string => {
        const owner = entry.owner ?? { kind: 'thread' as const, sessionId: entry.sessionId }
        if (owner.kind === 'thread') return `thread:${owner.sessionId}`
        const key = owner.routing === 'per-key' ? (entry.routeKey ?? null) : null
        return `agent:${owner.handle}:${owner.routing === 'per-key' && key !== null ? `key:${key}` : 'inbox'}`
      }

      const deliverGroup = Effect.fn('mcp events deliver')(function* (pending: ReadonlyArray<PendingDelivery>) {
        const first = pending[0]
        if (first === undefined) return
        yield* Effect.annotateCurrentSpan({ 'dshx.mcp_events.events': pending.length, 'dshx.mcp_events.owner': RouteKeys.ownerOf(first).kind })
        for (const batch of batchesOf(pending)) {
          const owner = first.owner ?? { kind: 'thread' as const, sessionId: first.sessionId }
          const defaultNote = (yield* settingsService.get).eventNote
          if (owner.kind === 'thread') {
            const note = (yield* inboxes.noteForThread(owner.sessionId)) ?? defaultNote
            yield* sessions.message({ sessionId: owner.sessionId, text: renderBatch(batch, note), target: 'next-step', wake: true })
          } else {
            const target = yield* inboxes.targetFor(owner, owner.routing === 'per-key' ? (first.routeKey ?? null) : null)
            const body = renderBatch(batch, (yield* inboxes.noteOf(owner.handle)) ?? defaultNote)
            yield* sessions.message({
              sessionId: target.sessionId,
              text: target.intro === null ? body : `${target.intro}\n\n${body}`,
              target: 'next-step',
              wake: true,
            })
            yield* target.delivered
          }
          yield* store.deletePending(batch.map(entry => entry.key))
        }
      })

      const flush = Effect.gen(function* () {
        const pending = yield* store.listPending()
        if (pending.length === 0) return
        const now = yield* Clock.currentTimeMillis
        const waiting = yield* Ref.get(backoff)
        const byDestination = new Map<string, PendingDelivery[]>()
        for (const entry of pending) {
          const destination = destinationOf(entry)
          const list = byDestination.get(destination) ?? []
          list.push(entry)
          byDestination.set(destination, list)
        }
        for (const [destination, entries] of byDestination) {
          const held = waiting.get(destination)
          if (held !== undefined && held.until > now) continue
          yield* deliverGroup(entries).pipe(
            Effect.andThen(Ref.update(backoff, current => new Map([...current].filter(([key]) => key !== destination)))),
            Effect.catchCause(cause =>
              Effect.gen(function* () {
                const attempts = (held?.attempts ?? 0) + 1
                const delay = Math.min(MAX_BACKOFF_MS, 5_000 * 2 ** (attempts - 1))
                const lastError = String(cause).slice(0, 300)
                yield* Ref.update(backoff, current => new Map([...current, [destination, { attempts, until: now + delay, lastError }]]))
                yield* Effect.logWarning(`mcp-events could not deliver to ${destination}; retrying in ${String(Math.round(delay / 1000))} s`, cause)
              }),
            ),
          )
        }
      }).pipe(
        Effect.catchCause(cause => Effect.logWarning('mcp-events delivery pass failed; the next pass retries', cause)),
        Effect.withSpan('mcp events flush'),
      )

      // Wait for an arrival or the retry tick, let a burst settle, then deliver everything pending.
      const loop = Effect.gen(function* () {
        yield* Effect.raceFirst(Queue.take(receiver.arrivals), Effect.sleep(RETRY_TICK))
        yield* Effect.sleep(BATCH_WINDOW)
        yield* Queue.clear(receiver.arrivals)
        yield* flush
      }).pipe(Effect.forever)

      yield* DshxPlugin.worker(Effect.andThen(flush, loop))

      return Deliverer.of({ flush, backoff: Ref.get(backoff) })
    }),
  )
}
