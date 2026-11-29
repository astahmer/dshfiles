import { randomUUID } from 'node:crypto'
import { ProjectionPatches, type PatchJson } from '@dshfiles/session-source-port/projection-patch'
import { Clock, Context, Deferred, Duration, Effect, Layer, Option, PubSub, RcMap, Ref, Schedule, Schema, type Scope, Stream } from 'effect'
import { remoteApprovalWireSchema, remoteQuestionWireSchema, type RemoteInteraction } from './api.js'
import type { Gateway, RemoteEventOutcome } from './connectors/gateway.js'
import type { GatewayRequestError, GatewayStreamError } from './errors.js'
import type { QuestionWaitAddress, QuestionWaitFrame } from './question-wait-remote.js'
import { RuntimePool } from './runtime-pool.js'
import { SchemaFields } from './schema.js'

/** A reconnect within this window keeps the bridge, so a mirrored Session's stream can drop without losing its claims. */
const idleTimeToLive = Duration.seconds(30)
const reconnectDelay = Duration.seconds(3)
const maxReconnectMillis = 60_000
/** A stream that stayed up this long was healthy, so its next drop starts the backoff again. */
const healthyMillis = 30_000
/** A browser's feed reads at least every 15 seconds; twice that without a read means nobody is looking. */
const watchWindow = Duration.seconds(45)
const maxInteractions = 200

/** The frames of the owner's event stream this Host acts on; every other frame decodes to nothing. */
const decodeEventFrame = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({ type: Schema.Literal('ready'), clientId: Schema.String }).pipe(SchemaFields.passthrough),
    Schema.Struct({ type: Schema.Literal('cancel'), eventId: Schema.String }).pipe(SchemaFields.passthrough),
    Schema.Struct({
      type: Schema.Literal('waterfall'),
      event: Schema.Literals(['user-questions/request', 'approval/request']),
      eventId: Schema.String,
      agentId: Schema.String,
      request: Schema.Unknown,
    }).pipe(SchemaFields.passthrough),
  ]),
)
type EventFrame = Option.Option.Value<ReturnType<typeof decodeEventFrame>>
const decodeQuestionRequest = Schema.decodeUnknownOption(remoteQuestionWireSchema)
const decodeApprovalRequest = Schema.decodeUnknownOption(remoteApprovalWireSchema)
/** One committed event's projection changes; only a `projection-patch` frame may carry patches. */
const decodeProjection = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.Literals(['projection', 'projection-patch']),
    sessionId: Schema.String,
    seq: Schema.Number,
    changes: Schema.Array(
      Schema.Union([Schema.Struct({ key: Schema.String, val: Schema.MutableJson }), Schema.Struct({ key: Schema.String, patch: Schema.Unknown })]),
    ),
  }).pipe(SchemaFields.passthrough),
)
/** A control-stream patch that does not fit the value this connection holds; the connection ends and reopens. */
class ProjectionPatchMisfit extends Schema.TaggedError<ProjectionPatchMisfit>()('ProjectionPatchMisfit', {
  key: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

/** One passive delivery. Claims listening to `released` are each owned by their browser stream. */
interface Held {
  readonly interaction: RemoteInteraction
  readonly gateway: Gateway
  readonly released: Deferred.Deferred<void>
}

/** One open event stream of one runtime; a reconnect gets a new client id, and the owner delivers what is pending again. */
interface Connection {
  readonly clientId: string
  readonly held: ReadonlyMap<string, Held>
}

/** A held request that is gone, for the person who tried to answer it. */
export const interactionGone = {
  ok: false,
  code: 'interaction-not-found',
  message: 'This request is no longer waiting: it was answered elsewhere, timed out, or the host disconnected. Check the thread before answering again.',
} as const

/**
 * How long to wait before reopening a runtime's stream: short after a healthy connection, doubling while it keeps
 * failing, so an offline host is not dialled every few seconds for as long as a browser is open.
 */
export const nextReconnectMillis = (input: { readonly previousMillis: number; readonly connectedMillis: number }): number =>
  input.connectedMillis >= healthyMillis ? Duration.toMillis(reconnectDelay) : Math.min(input.previousMillis * 2, maxReconnectMillis)

/** One finished projection value at the owning runtime's own event sequence. */
export interface RemoteProjectionUpdate {
  readonly sessionId: string
  readonly key: string
  readonly value: unknown
  readonly seq: number
}

const toRequest = (frame: { readonly event: string; readonly request: unknown }): RemoteInteraction['request'] | undefined => {
  if (frame.event === 'approval/request') {
    const decoded = decodeApprovalRequest(frame.request)
    if (Option.isNone(decoded)) return undefined
    const { callId, displayReason, reason, toolName } = decoded.value
    return {
      kind: 'approval',
      toolName,
      ...(callId !== undefined && { callId }),
      ...(reason !== undefined && { reason }),
      ...(displayReason !== undefined && { displayReason }),
    }
  }
  const decoded = decodeQuestionRequest(frame.request)
  if (Option.isNone(decoded)) return undefined
  const callId = decoded.value.wait?.callId
  return {
    kind: 'question',
    questions: decoded.value.questions,
    ...(callId !== undefined && { callId }),
    ...(callId !== undefined && decoded.value.wait?.timed === true && { timedDelivery: randomUUID() }),
  }
}

/**
 * Questions and approvals of the runtimes whose Sessions this Host mirrors.
 *
 * The owning runtime forwards these waterfalls only to an owner Client it can reach, so this Host becomes one: while a
 * mirrored Session is followed, or a browser here reads what remote threads wait on, it opens the runtime's own
 * `$events` stream and holds each request, and an answer goes
 * back as `$events/result` over that connection. The owner still decides: it accepts a result only for a request it
 * delivered to this client, and the first answer from any Client settles it. Nothing here fabricates a request, and
 * nothing answers `next`, so a request no one here answers stays on the owner for its own UI.
 */
export class RemoteInteractions extends Context.Service<
  RemoteInteractions,
  {
    /** Keep the runtime's event stream open for the Scope. */
    readonly hold: (runtimeId: string) => Effect.Effect<void, never, Scope.Scope>
    /** Keep these runtimes' streams open while someone keeps asking, so a thread that is not open still reports what it waits on. */
    readonly watch: (runtimeIds: readonly string[]) => Effect.Effect<void>
    /** Every outstanding delivery, oldest first. Observing does not claim a native wait. */
    readonly list: Effect.Effect<readonly RemoteInteraction[]>
    /** Hold just this browser's native timed claim; cancellation closes only its own stream. */
    readonly attachQuestionWait: (address: QuestionWaitAddress) => Stream.Stream<QuestionWaitFrame, GatewayStreamError>
    /** One held request of one Session, when the owner still waits on it. */
    readonly find: (input: { readonly sessionId: string; readonly id: string }) => Effect.Effect<RemoteInteraction | undefined>
    /** Send one outcome to the owner and stop holding the request. */
    readonly settle: (input: {
      readonly interaction: RemoteInteraction
      readonly outcome: RemoteEventOutcome
    }) => Effect.Effect<{ readonly ok: true } | typeof interactionGone, Effect.Error<ReturnType<RuntimePool['Service']['acquire']>> | GatewayRequestError>
    /** Each change of what is held. */
    readonly changes: Stream.Stream<void>
    /** Finished projection values of a followed runtime's Sessions, which its `follow` stream does not carry. */
    readonly projections: Stream.Stream<RemoteProjectionUpdate>
  }
>()('@dshfiles/multi-host/RemoteInteractions') {
  static readonly layer = Layer.effect(
    RemoteInteractions,
    Effect.gen(function* () {
      const pool = yield* RuntimePool
      const connections = yield* Ref.make<ReadonlyMap<string, Connection>>(new Map())
      const changed = yield* PubSub.sliding<void>(1)
      const projected = yield* PubSub.unbounded<RemoteProjectionUpdate>()
      const announce = PubSub.publish(changed, undefined)

      const update = (runtimeId: string, change: (connection: Connection) => Connection) =>
        Ref.update(connections, current => {
          const connection = current.get(runtimeId)
          if (connection === undefined) return current
          return new Map(current).set(runtimeId, change(connection))
        })

      const releaseAll = (connection: Connection | undefined) =>
        Effect.forEach(connection?.held.values() ?? [], held => Deferred.succeed(held.released, undefined), { discard: true })

      /** The owner's stream ended, so every delivery ended with it; the next stream receives what is still pending. */
      const disconnect = (runtimeId: string) =>
        Effect.gen(function* () {
          const previous = yield* Ref.modify(connections, current => {
            const next = new Map(current)
            next.delete(runtimeId)
            return [current.get(runtimeId), next] as const
          })
          yield* releaseAll(previous)
          if (previous !== undefined && previous.held.size > 0) yield* announce
        })

      const drop = (runtimeId: string, eventId: string) =>
        Effect.gen(function* () {
          const held = (yield* Ref.get(connections)).get(runtimeId)?.held.get(eventId)
          if (held === undefined) return
          yield* update(runtimeId, connection => {
            const remaining = new Map(connection.held)
            remaining.delete(eventId)
            return { ...connection, held: remaining }
          })
          yield* Deferred.succeed(held.released, undefined)
          yield* announce
        })

      const attachQuestionWait = (address: QuestionWaitAddress) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const held = (yield* Ref.get(connections)).get(address.runtimeId)?.held.get(address.interactionId)
            const request = held?.interaction.request
            if (
              held === undefined ||
              held.interaction.sessionId !== address.sessionId ||
              request?.kind !== 'question' ||
              request.callId !== address.callId ||
              request.timedDelivery !== address.deliveryId
            )
              return Stream.empty
            return held.gateway
              .stream({ endpoint: 'userQuestions/attachWait', args: { agentId: address.sessionId, callId: address.callId } })
              .pipe(
                Stream.interruptWhen(Deferred.await(held.released)),
                Stream.filter(Schema.is(Schema.Struct({ remainingMs: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)) }))),
                Stream.withSpan('multi-host remote question wait', { attributes: { 'dshx.multi-host.runtime_id': address.runtimeId } }),
              )
          }),
        )

      const handle = (runtimeId: string, gateway: Gateway, frame: EventFrame): Effect.Effect<void, never, Scope.Scope> =>
        Effect.gen(function* () {
          if (frame.type === 'ready') {
            yield* releaseAll((yield* Ref.get(connections)).get(runtimeId))
            yield* Ref.update(connections, current => new Map(current).set(runtimeId, { clientId: frame.clientId, held: new Map() }))
            return
          }
          if (frame.type === 'cancel') return yield* drop(runtimeId, frame.eventId)
          const { agentId, eventId } = frame
          const request = toRequest(frame)
          const connection = (yield* Ref.get(connections)).get(runtimeId)
          if (request === undefined || connection === undefined || connection.held.size >= maxInteractions) return
          if (connection.held.has(eventId)) yield* drop(runtimeId, eventId)
          const released = yield* Deferred.make<void>()
          const interaction: RemoteInteraction = { id: eventId, runtimeId, sessionId: agentId, request }
          yield* update(runtimeId, current => ({
            ...current,
            held: new Map(current.held).set(eventId, { interaction, gateway, released }),
          }))
          yield* announce
        })

      /** A dropped control stream only pauses live values: the next `follow` snapshot carries them, so it is simply reopened. */
      /**
       * A controller from this fork sends a projection's later values as patches against the last value the same stream
       * carried, so each connection keeps those values; a misfit patch ends the connection and the next one starts over.
       */
      const followProjections = (gateway: Gateway) =>
        Effect.suspend(() => {
          const cells = new Map<string, PatchJson>()
          return gateway.stream({ endpoint: 'session/control', args: {} }).pipe(
            Stream.runForEach(frame =>
              Option.match(decodeProjection(frame), {
                onNone: () => Effect.void,
                onSome: update =>
                  Effect.forEach(
                    update.changes,
                    change =>
                      Effect.flatMap(
                        Effect.suspend(() => {
                          const cell = ProjectionPatches.cell(update.sessionId, change.key)
                          if ('val' in change) {
                            cells.set(cell, change.val)
                            return Effect.succeed(change.val)
                          }
                          const previous = cells.get(cell)
                          if (update.type === 'projection' || previous === undefined) return Effect.fail(new ProjectionPatchMisfit({ key: change.key }))
                          return Effect.try({
                            try: () => ProjectionPatches.apply(previous, ProjectionPatches.decode(change.patch)),
                            catch: cause => new ProjectionPatchMisfit({ key: change.key, cause }),
                          }).pipe(Effect.tap(value => Effect.sync(() => cells.set(cell, value))))
                        }),
                        value => PubSub.publish(projected, { sessionId: update.sessionId, key: change.key, value, seq: update.seq }),
                      ),
                    { discard: true },
                  ),
              }),
            ),
          )
        }).pipe(Effect.ignore, Effect.repeat(Schedule.spaced(reconnectDelay)))

      const connectOnce = (runtimeId: string) =>
        Effect.scoped(
          Effect.flatMap(pool.acquire(runtimeId), lease =>
            Effect.gen(function* () {
              yield* Effect.forkScoped(followProjections(lease.gateway))
              yield* Stream.runForEach(lease.gateway.events, raw =>
                Option.match(decodeEventFrame(raw), { onNone: () => Effect.void, onSome: frame => handle(runtimeId, lease.gateway, frame) }),
              )
            }).pipe(Effect.withSpan('multi-host remote interactions follow', { attributes: { 'dshx.multi-host.runtime_id': runtimeId } })),
          ),
        ).pipe(Effect.ensuring(disconnect(runtimeId)), Effect.ignore)

      const followForever = (runtimeId: string) =>
        Effect.gen(function* () {
          const delay = yield* Ref.make(Duration.toMillis(reconnectDelay) / 2)
          return yield* Effect.forever(
            Effect.gen(function* () {
              const openedAt = yield* Clock.currentTimeMillis
              yield* connectOnce(runtimeId)
              const connectedMillis = (yield* Clock.currentTimeMillis) - openedAt
              const next = nextReconnectMillis({ previousMillis: yield* Ref.get(delay), connectedMillis })
              yield* Ref.set(delay, next)
              yield* Effect.sleep(Duration.millis(next))
            }),
          )
        })

      const bridges = yield* RcMap.make({
        lookup: (runtimeId: string) => Effect.asVoid(Effect.forkScoped(followForever(runtimeId))),
        idleTimeToLive,
      })

      const list = Effect.map(Ref.get(connections), current =>
        [...current.values()].flatMap(connection => [...connection.held.values()].map(held => held.interaction)),
      )

      const find = (input: { readonly sessionId: string; readonly id: string }) =>
        Effect.map(list, rows => rows.find(row => row.id === input.id && row.sessionId === input.sessionId))

      const settle = Effect.fn('multi-host remote interaction settle')(function* (input: {
        readonly interaction: RemoteInteraction
        readonly outcome: RemoteEventOutcome
      }) {
        const { id, runtimeId } = input.interaction
        const connection = (yield* Ref.get(connections)).get(runtimeId)
        if (connection?.held.has(id) !== true) return interactionGone
        yield* pool.use(runtimeId, gateway => gateway.answerEvent({ clientId: connection.clientId, eventId: id, outcome: input.outcome }), { mutation: true })
        yield* drop(runtimeId, id)
        return { ok: true as const }
      })

      const layerScope = yield* Effect.scope
      const watched = yield* Ref.make<ReadonlyMap<string, number>>(new Map())

      /** Hold one runtime's stream until nobody has asked about it for a whole window. */
      const keepWatching = (runtimeId: string) =>
        Effect.scoped(
          Effect.gen(function* () {
            yield* RcMap.get(bridges, runtimeId)
            yield* Effect.repeat(Effect.sleep(watchWindow), {
              while: () =>
                Effect.gen(function* () {
                  const seenAt = (yield* Ref.get(watched)).get(runtimeId) ?? 0
                  return (yield* Clock.currentTimeMillis) - seenAt < Duration.toMillis(watchWindow)
                }),
            })
          }),
        ).pipe(
          Effect.ensuring(
            Ref.update(watched, current => {
              const next = new Map(current)
              next.delete(runtimeId)
              return next
            }),
          ),
        )

      const watch = (runtimeIds: readonly string[]) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis
          const fresh = yield* Ref.modify(watched, current => {
            const next = new Map(current)
            for (const runtimeId of runtimeIds) next.set(runtimeId, now)
            return [runtimeIds.filter(runtimeId => !current.has(runtimeId)), next] as const
          })
          yield* Effect.forEach(fresh, runtimeId => Effect.forkIn(keepWatching(runtimeId), layerScope), { discard: true })
        })

      return RemoteInteractions.of({
        hold: runtimeId => RcMap.get(bridges, runtimeId),
        watch,
        list,
        attachQuestionWait,
        find,
        settle,
        changes: Stream.fromPubSub(changed),
        projections: Stream.fromPubSub(projected),
      })
    }),
  )
}
