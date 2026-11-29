import { DshxPlugin } from '@dshfiles/dshx/effect'
import { Clock, Context, Deferred, Duration, Effect, FiberMap, Layer, Option, Queue, Ref, Schema } from 'effect'
import { McpWireError, type StreamFrame } from './mcp-wire.js'
import { decodeOccurrence, decodePushActive, decodePushError, decodePushHeartbeat } from './protocol.js'
import { Receiver } from './receiver.js'
import { describeWireError, McpServers, PERMANENT_CODES } from './servers.js'
import { McpEventsSettingsService } from './settings.js'
import { EventStore, type Route } from './store.js'

/** Suggested heartbeat; the server's grant on `notifications/events/active` is authoritative. */
const SUGGESTED_HEARTBEAT_MS = 25_000
/** Until the server grants an interval, its first frame must come within this. */
const OPEN_TIMEOUT_MS = 30_000
const MAX_BACKOFF_MS = 60_000
const RECONCILE_EVERY = Duration.seconds(30)

export type StreamOutcome = { readonly kind: 'active' } | { readonly kind: 'failed'; readonly message: string }

/** The stream ended (server closed it, or it went quiet); reconnect with the cursor. */
class StreamEnded extends Schema.TaggedError<StreamEnded>()('StreamEnded', { reason: Schema.String }) {}
/** The server refused or terminated the subscription; reconnecting cannot help. */
class StreamRefused extends Schema.TaggedError<StreamRefused>()('StreamRefused', { message: Schema.String }) {}

const isPush = (route: Route): boolean => route.mcp !== null && route.mcp.mode === 'push'

/**
 * One held `events/stream` per push subscription (SEP-3415 §Push-Based Delivery): events are stored like webhook
 * deliveries, the cursor is persisted on every event and heartbeat, a quiet stream (3 × heartbeat) or a dropped one
 * reconnects with that cursor after a jittered backoff, and a refusal or `terminated` marks the subscription failed and
 * tells its thread.
 */
export class PushStreams extends Context.Service<
  PushStreams,
  {
    /** Run the stream for this route if it is not running yet; resolves with its first outcome (or after `waitMs`). */
    readonly start: (hash: string, waitMs: number) => Effect.Effect<StreamOutcome | undefined>
    readonly stop: (hash: string) => Effect.Effect<void>
    readonly running: Effect.Effect<number>
  }
>()('@dshfiles/mcp-events/PushStreams') {
  static readonly layer = Layer.effect(
    PushStreams,
    Effect.gen(function* () {
      const store = yield* EventStore
      const servers = yield* McpServers
      const settingsService = yield* McpEventsSettingsService
      const receiver = yield* Receiver
      const fibers = yield* FiberMap.make<string>()
      const firsts = yield* Ref.make<ReadonlyMap<string, Deferred.Deferred<StreamOutcome>>>(new Map())

      const settle = (hash: string, outcome: StreamOutcome) =>
        Effect.gen(function* () {
          const deferred = (yield* Ref.get(firsts)).get(hash)
          if (deferred !== undefined) yield* Deferred.succeed(deferred, outcome)
        })

      const notice = (route: Route, name: string, text: string) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis
          const stored = yield* store.accept({
            route,
            deliveryId: `notice:${String(now)}`,
            events: [
              {
                eventId: `notice:${route.hash.slice(0, 8)}:${String(now)}`,
                name,
                timestamp: new Date(now).toISOString(),
                kind: 'notice',
                data: { notice: text },
              },
            ],
          })
          if (stored > 0) yield* Queue.offer(receiver.arrivals, undefined)
        })

      /** Apply one frame; returns the granted heartbeat when the frame is `active`. */
      const apply = Effect.fn('mcp events push frame')(function* (hash: string, frame: StreamFrame, connectedBefore: boolean) {
        if (frame.kind === 'end') return yield* new StreamEnded({ reason: 'the server closed the stream' })
        const current = yield* store.getRoute(hash)
        if (Option.isNone(current)) return yield* new StreamRefused({ message: 'The subscription was removed.' })
        const route = current.value
        switch (frame.method) {
          case 'notifications/events/active': {
            const active = Option.getOrUndefined(decodePushActive(frame.params))
            const now = yield* Clock.currentTimeMillis
            yield* store.updateRoute(hash, value => ({
              ...value,
              status: 'active',
              lastError: null,
              mcp: value.mcp === null ? null : { ...value.mcp, cursor: active?.cursor ?? value.mcp.cursor, lastRefreshAt: now },
            }))
            if (active?.truncated === true && connectedBefore)
              yield* notice(route, 'mcp-events.gap', 'The server could not replay everything since the last connection: some events may be missing.')
            yield* settle(hash, { kind: 'active' })
            return active?.heartbeatMs
          }
          case 'notifications/events/event': {
            const occurrence = decodeOccurrence(frame.params)
            if (Option.isNone(occurrence)) return undefined
            const event = occurrence.value
            // A stream carries only its own subscription's events; anything else is the server's mistake, not ours to deliver.
            if (event.name !== route.mcp?.name) return undefined
            const stored = yield* store.accept({
              route,
              deliveryId: `push:${event.eventId}`,
              events: [{ eventId: event.eventId, name: event.name, timestamp: event.timestamp, data: event.data, kind: 'event' }],
              cursor: event.cursor,
            })
            if (stored > 0) yield* Queue.offer(receiver.arrivals, undefined)
            return undefined
          }
          case 'notifications/events/heartbeat': {
            const cursor = Option.getOrUndefined(decodePushHeartbeat(frame.params))?.cursor
            if (cursor !== undefined && cursor !== null && cursor !== route.mcp?.cursor)
              yield* store.updateRoute(hash, value => (value.mcp === null ? value : { ...value, mcp: { ...value.mcp, cursor } }))
            return undefined
          }
          case 'notifications/events/error': {
            const message = Option.getOrUndefined(decodePushError(frame.params))?.error.message ?? 'upstream error'
            yield* store.updateRoute(hash, value => ({ ...value, lastError: `The server reported a temporary error: ${message.slice(0, 300)}` }))
            return undefined
          }
          case 'notifications/events/terminated': {
            const error = Option.getOrUndefined(decodePushError(frame.params))?.error
            return yield* new StreamRefused({
              message: `The server ended the subscription${error === undefined ? '' : ` (${String(error.code)} ${error.message})`}. Subscribe again if it should continue.`,
            })
          }
          default:
            return undefined
        }
      })

      /** One connection: open, apply frames in order, end when the server closes or the heartbeat stops. */
      const connectOnce = (hash: string, connectedBefore: boolean) =>
        Effect.gen(function* () {
          const current = yield* store.getRoute(hash)
          if (Option.isNone(current) || current.value.mcp === null) return yield* new StreamRefused({ message: 'The subscription was removed.' })
          const mcp = current.value.mcp
          const settings = yield* settingsService.get
          const server = yield* servers.find(settings, mcp.serverId).pipe(Effect.mapError(error => new StreamRefused({ message: error.message })))
          const connection = yield* servers.connect(server).pipe(Effect.mapError(error => new StreamEnded({ reason: error.message })))
          const frames = yield* Queue.unbounded<StreamFrame>()
          const lastSeen = yield* Ref.make(yield* Clock.currentTimeMillis)
          const deadline = yield* Ref.make(OPEN_TIMEOUT_MS)
          const reader = Effect.tryPromise({
            try: signal =>
              connection.stream(
                { name: mcp.name, arguments: mcp.arguments, cursor: mcp.cursor, heartbeatMs: SUGGESTED_HEARTBEAT_MS },
                frame => {
                  Queue.offerUnsafe(frames, frame)
                },
                signal,
              ),
            catch: error => error,
          }).pipe(
            Effect.andThen(Queue.offer(frames, { kind: 'end' })),
            Effect.catch((error): Effect.Effect<never, StreamEnded | StreamRefused> =>
              error instanceof McpWireError && error.kind === 'rpc' && error.code !== undefined && PERMANENT_CODES.has(error.code)
                ? Effect.fail(new StreamRefused({ message: describeWireError(mcp.serverId, error, '').message }))
                : Effect.fail(new StreamEnded({ reason: error instanceof Error ? error.message : String(error) })),
            ),
          )
          const consumer = Effect.gen(function* () {
            for (;;) {
              const frame = yield* Queue.take(frames)
              yield* Ref.set(lastSeen, yield* Clock.currentTimeMillis)
              const granted = yield* apply(hash, frame, connectedBefore)
              if (granted !== undefined && granted > 0) yield* Ref.set(deadline, granted * 3)
            }
          })
          const watchdog = Effect.gen(function* () {
            for (;;) {
              yield* Effect.sleep(Duration.seconds(1))
              const quietFor = (yield* Clock.currentTimeMillis) - (yield* Ref.get(lastSeen))
              if (quietFor > (yield* Ref.get(deadline))) return yield* new StreamEnded({ reason: `no message for ${String(Math.round(quietFor / 1000))} s` })
            }
          })
          // The first of the three to end decides; the others are interrupted (the fetch is aborted).
          return yield* Effect.raceAllFirst([reader.pipe(Effect.andThen(Effect.never)), consumer, watchdog])
        }).pipe(
          // A storage failure is transient here: drop the connection and resume from the stored cursor.
          Effect.catchTag('EventStoreFailure', error => Effect.fail(new StreamEnded({ reason: error.message }))),
          Effect.withSpan('mcp events push connect', { attributes: { 'dshx.mcp_events.reconnect': connectedBefore } }),
        )

      const supervise = (hash: string) =>
        Effect.gen(function* () {
          let attempt = 0
          let connectedBefore = false
          for (;;) {
            const result = yield* Effect.result(connectOnce(hash, connectedBefore))
            if (result._tag === 'Success') continue
            const failure = result.failure
            if (failure._tag === 'StreamRefused') {
              const route = yield* store.getRoute(hash)
              if (Option.isSome(route)) {
                const wasActive = route.value.status === 'active'
                yield* store.updateRoute(hash, value => ({ ...value, status: 'failed', lastError: failure.message.slice(0, 400) }))
                if (wasActive) yield* notice(route.value, 'mcp-events.terminated', failure.message)
              }
              yield* settle(hash, { kind: 'failed', message: failure.message })
              return
            }
            const route = yield* store.getRoute(hash)
            if (Option.isNone(route)) return
            // An active route came up once: the next connections are resumes.
            if (route.value.status === 'active') {
              connectedBefore = true
              attempt = 0
            }
            attempt += 1
            const delay = Math.min(MAX_BACKOFF_MS, 1_000 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 1_000)
            yield* store.updateRoute(hash, value => ({
              ...value,
              lastError: `Push stream: ${failure.reason.slice(0, 300)}. Reconnecting in ${String(Math.round(delay / 1000))} s.`,
            }))
            // The very first connection failing is an answer for the caller waiting on subscribe.
            if (!connectedBefore && attempt === 1) yield* settle(hash, { kind: 'failed', message: failure.reason })
            yield* Effect.sleep(Duration.millis(delay))
          }
        }).pipe(
          Effect.catchCause(cause => Effect.logWarning(`mcp-events push stream for route ${hash.slice(0, 16)} stopped`, cause)),
          Effect.ensuring(Ref.update(firsts, current => new Map([...current].filter(([key]) => key !== hash)))),
        )

      const start = Effect.fn('mcp events push start')(function* (hash: string, waitMs: number) {
        const deferred = yield* Deferred.make<StreamOutcome>()
        yield* Ref.update(firsts, current => new Map([...current, [hash, deferred]]))
        yield* FiberMap.run(fibers, hash, supervise(hash), { onlyIfMissing: true })
        return yield* Deferred.await(deferred).pipe(Effect.timeoutOption(Duration.millis(waitMs)), Effect.map(Option.getOrUndefined))
      })

      const stop = (hash: string) => FiberMap.remove(fibers, hash)

      /** After a restart, and whenever a route was added elsewhere: every non-failed push route has its stream. */
      const reconcile = Effect.gen(function* () {
        const routes = (yield* store.listRoutes()).filter(isPush)
        const wanted = new Set(routes.filter(route => route.status !== 'failed').map(route => route.hash))
        for (const hash of wanted) if (!(yield* FiberMap.has(fibers, hash))) yield* FiberMap.run(fibers, hash, supervise(hash), { onlyIfMissing: true })
        for (const route of routes) if (!wanted.has(route.hash)) yield* FiberMap.remove(fibers, route.hash)
      }).pipe(
        Effect.catchCause(cause => Effect.logWarning('mcp-events push reconcile failed; retrying', cause)),
        Effect.withSpan('mcp events push reconcile'),
      )
      yield* DshxPlugin.worker(Effect.forever(Effect.andThen(reconcile, Effect.sleep(RECONCILE_EVERY))))

      return PushStreams.of({ start, stop, running: FiberMap.size(fibers) })
    }),
  )
}
