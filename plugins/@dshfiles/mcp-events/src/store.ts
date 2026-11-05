import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { PluginStorage } from '@dshfiles/dshx/effect/plugin-storage'
import { Clock, Context, Effect, Layer, Option, Schema, Semaphore } from 'effect'
import { deliveryModes } from './protocol.js'

/**
 * Durable state, in the plugin's own storage namespace:
 * - `route/<hash>`: one inbound route (an MCP Events subscription or a generic webhook), keyed by the SHA-256 of the
 *   random path segment in its public URL, so a stored record never reveals a working URL for a generic webhook.
 * - `pending/<time>-<uuid>`: events accepted (2xx) but not yet handed to their thread.
 * - `seen/<hash>`: the latest delivery ids per route, to drop retried deliveries.
 */

const NAMESPACE = '@dshfiles/mcp-events'
const MAX_SEEN = 256
const PAGE = 200

export const routeKinds = ['mcp-events', 'webhook'] as const
export type RouteKind = (typeof routeKinds)[number]

const mcpRouteSchema = Schema.Struct({
  serverId: Schema.String,
  serverUrl: Schema.String,
  name: Schema.String,
  arguments: Schema.Record(Schema.String, Schema.Json),
  /** push: a held `events/stream`; webhook (or absent, routes from before push): signed POSTs to `callbackUrl`. */
  mode: Schema.optionalKey(Schema.Literals(deliveryModes)),
  /** The `whsec_` secret this client generated; deliveries are verified with it (webhook mode; empty for push). */
  secret: Schema.String,
  /** The random path segment; with the public URL it rebuilds the callback URL on refresh. */
  pathSegment: Schema.String,
  /** The callback URL the server currently delivers to. */
  callbackUrl: Schema.String,
  subscriptionId: Schema.NullOr(Schema.String),
  refreshBefore: Schema.NullOr(Schema.String),
  cursor: Schema.NullOr(Schema.String),
  lastRefreshAt: Schema.NullOr(Schema.Number),
})

const webhookRouteSchema = Schema.Struct({
  /** SHA-256 of the bearer token the sender must present; null when the secret URL alone authorizes. */
  tokenSha256: Schema.NullOr(Schema.String),
  adapter: Schema.String,
})

/**
 * Who receives a route's events. `thread`: one fixed thread. `agent`: a standing subscription of an agent, delivered
 * to its inbox thread (`inbox`) or to one thread per value of `keyPath` in the event data (`per-key`, e.g. one thread
 * per Discord channel); those threads are created as the agent when first needed.
 */
export const ownerSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('thread'), sessionId: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal('agent'),
    handle: Schema.String,
    routing: Schema.Literals(['inbox', 'per-key']),
    keyPath: Schema.NullOr(Schema.String),
  }),
])
export type RouteOwner = typeof ownerSchema.Type
export type AgentOwner = Extract<RouteOwner, { readonly kind: 'agent' }>

export const routeSchema = Schema.Struct({
  hash: Schema.String,
  kind: Schema.Literals(routeKinds),
  label: Schema.String,
  /** The thread for a thread-owned route; empty for an agent-owned one (its threads are resolved at delivery). */
  sessionId: Schema.String,
  /** Absent on routes stored before agents could own one: those belong to `sessionId`. */
  owner: Schema.optionalKey(ownerSchema),
  /** "Until settled": the route removes itself at this time… */
  expiresAt: Schema.optionalKey(Schema.Number),
  /** …or once it received this many events. */
  maxEvents: Schema.optionalKey(Schema.Number),
  createdAt: Schema.Number,
  status: Schema.Literals(['pending', 'active', 'failed']),
  lastError: Schema.NullOr(Schema.String),
  lastEventAt: Schema.NullOr(Schema.Number),
  received: Schema.Number,
  mcp: Schema.NullOr(mcpRouteSchema),
  webhook: Schema.NullOr(webhookRouteSchema),
})
export type Route = typeof routeSchema.Type
export type McpRoute = Route & { readonly mcp: typeof mcpRouteSchema.Type }

export const inboundEventSchema = Schema.Struct({
  eventId: Schema.String,
  name: Schema.String,
  timestamp: Schema.String,
  data: Schema.Json,
  /** `event` for occurrences; `notice` for protocol signals (gap, termination) the agent should know about. */
  kind: Schema.Literals(['event', 'notice']),
})
export type InboundEvent = typeof inboundEventSchema.Type

export const pendingSchema = Schema.Struct({
  key: Schema.String,
  routeHash: Schema.String,
  routeLabel: Schema.String,
  routeKind: Schema.Literals(routeKinds),
  sessionId: Schema.String,
  /** The route's owner when it was stored; an agent owner's thread is resolved when the event is delivered. */
  owner: Schema.optionalKey(ownerSchema),
  /** The `per-key` routing value read from the event data; null when absent. */
  routeKey: Schema.optionalKey(Schema.NullOr(Schema.String)),
  receivedAt: Schema.Number,
  event: inboundEventSchema,
})
export type PendingDelivery = typeof pendingSchema.Type

const decodeRoute = Schema.decodeUnknownOption(routeSchema)
const decodePending = Schema.decodeUnknownOption(pendingSchema)
const decodeSeen = Schema.decodeUnknownOption(Schema.Array(Schema.String))

const sha256Hex = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex')
/** 256 random bits, URL-safe: the unguessable part of a public route URL. */
const newPathSegment = (): string => randomBytes(32).toString('base64url')
/** The short id the agent and UI use for a route: a prefix of its hash, never the URL secret. */
const routeIdOf = (route: Pick<Route, 'hash'>): string => route.hash.slice(0, 16)

/** A route's owner, reading routes stored before owners existed as owned by their thread. */
const ownerOf = (route: Pick<Route, 'owner' | 'sessionId'>): RouteOwner => route.owner ?? { kind: 'thread', sessionId: route.sessionId }

/**
 * Read a `per-key` value from event data with a JSON Pointer (`/channel/id`). Strings and numbers become the key;
 * anything else (missing, object, empty) is null and goes to the agent's inbox.
 */
const keyAt = (data: Schema.Json, pointer: string | null): string | null => {
  if (pointer === null || pointer === '') return null
  let current: Schema.Json | undefined = data
  for (const raw of pointer.replace(/^\//, '').split('/')) {
    const segment = raw.replaceAll('~1', '/').replaceAll('~0', '~')
    if (current === null || typeof current !== 'object') return null
    current = Array.isArray(current) ? current[Number(segment)] : (Object.entries(current).find(([name]) => name === segment)?.[1] ?? undefined)
  }
  if (typeof current === 'number' && Number.isFinite(current)) return String(current)
  if (typeof current === 'string' && current.trim() !== '') return current.trim().slice(0, 120)
  return null
}

export class EventStoreFailure extends Schema.TaggedError<EventStoreFailure>()(
  'EventStoreFailure',
  { operation: Schema.String, cause: Schema.optional(Schema.Defect()) },
  { dshxWireCode: 'mcp-events-storage-failure' },
) {
  override get message(): string {
    return `The MCP events storage could not ${this.operation}. Nothing else changed; retry, or check the DSH Host log.`
  }
}

const make = Effect.gen(function* () {
  const storage = yield* PluginStorage
  // One writer at a time keeps read-modify-write updates (counters, seen ids) consistent.
  const lock = yield* Semaphore.make(1)
  const failed = (operation: string) => (cause: unknown) => new EventStoreFailure({ operation, cause })

  const listValues = Effect.fnUntraced(function* (prefix: string) {
    const values: unknown[] = []
    let cursor: string | undefined
    for (;;) {
      const page = yield* storage
        .list(cursor === undefined ? { prefix, limit: PAGE } : { prefix, limit: PAGE, cursor })
        .pipe(Effect.mapError(failed('list stored entries')))
      for (const entry of page.entries) values.push(entry.value)
      if (page.cursor === null) return values
      cursor = page.cursor
    }
  })

  const getRoute = Effect.fn('mcp events route read')(function* (hash: string) {
    const stored = yield* storage.get(`route/${hash}`).pipe(Effect.mapError(failed('read a route')))
    return Option.flatMap(stored, entry => decodeRoute(entry.value))
  })

  const listRoutes = Effect.fn('mcp events routes list')(function* () {
    const values = yield* listValues('route/')
    return values.flatMap(value => Option.toArray(decodeRoute(value))).sort((left, right) => left.createdAt - right.createdAt)
  })

  const putRoute = (route: Route) => storage.set(`route/${route.hash}`, route).pipe(Effect.mapError(failed('save a route')), Effect.asVoid)

  const saveRoute = Effect.fn('mcp events route save')(function* (route: Route) {
    yield* lock.withPermits(1)(putRoute(route))
  })

  /** Apply `update` to the stored route, if it still exists. */
  const updateRoute = Effect.fn('mcp events route update')(function* (hash: string, update: (route: Route) => Route) {
    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* getRoute(hash)
        if (Option.isNone(current)) return Option.none<Route>()
        const next = update(current.value)
        yield* putRoute(next)
        return Option.some(next)
      }),
    )
  })

  const deleteRoute = Effect.fn('mcp events route delete')(function* (hash: string) {
    yield* lock.withPermits(1)(
      Effect.gen(function* () {
        yield* storage.delete(`route/${hash}`).pipe(Effect.mapError(failed('delete a route')))
        yield* storage.delete(`seen/${hash}`).pipe(Effect.mapError(failed('delete a route')))
      }),
    )
  })

  /**
   * Durably accept deliveries for one route: drop the ids it already saw, persist the rest as pending, and count them.
   * Returns how many were new. Only after this succeeds may the receiver answer 2xx.
   */
  const accept = Effect.fn('mcp events accept')(function* (input: {
    readonly route: Route
    readonly deliveryId: string
    readonly events: ReadonlyArray<InboundEvent>
    readonly cursor?: string | null | undefined
  }) {
    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const seenEntry = yield* storage.get(`seen/${input.route.hash}`).pipe(Effect.mapError(failed('read delivery ids')))
        const seen = Option.getOrElse(
          Option.flatMap(seenEntry, entry => decodeSeen(entry.value)),
          (): ReadonlyArray<string> => [],
        )
        if (seen.includes(`d:${input.deliveryId}`)) return 0
        const fresh = input.events.filter(event => !seen.includes(`e:${event.eventId}`))
        const now = yield* Clock.currentTimeMillis
        for (const event of fresh) {
          const key = `pending/${String(now).padStart(15, '0')}-${randomUUID()}`
          const owner = ownerOf(input.route)
          const pending: PendingDelivery = {
            key,
            routeHash: input.route.hash,
            routeLabel: input.route.label,
            routeKind: input.route.kind,
            sessionId: input.route.sessionId,
            owner,
            routeKey: owner.kind === 'agent' && owner.routing === 'per-key' ? keyAt(event.data, owner.keyPath) : null,
            receivedAt: now,
            event,
          }
          yield* storage.set(key, pending).pipe(Effect.mapError(failed('save a received event')))
        }
        const nextSeen = [...seen, `d:${input.deliveryId}`, ...fresh.map(event => `e:${event.eventId}`)].slice(-MAX_SEEN)
        yield* storage.set(`seen/${input.route.hash}`, nextSeen).pipe(Effect.mapError(failed('save delivery ids')))
        const current = yield* getRoute(input.route.hash)
        if (Option.isSome(current)) {
          const route = current.value
          yield* putRoute({
            ...route,
            received: route.received + fresh.length,
            lastEventAt: fresh.length > 0 ? now : route.lastEventAt,
            mcp: route.mcp === null || input.cursor === undefined || input.cursor === null ? route.mcp : { ...route.mcp, cursor: input.cursor },
          })
        }
        return fresh.length
      }),
    )
  })

  const listPending = Effect.fn('mcp events pending list')(function* () {
    const values = yield* listValues('pending/')
    return values.flatMap(value => Option.toArray(decodePending(value)))
  })

  const deletePending = Effect.fn('mcp events pending delete')(function* (keys: ReadonlyArray<string>) {
    for (const key of keys) yield* storage.delete(key).pipe(Effect.mapError(failed('remove a delivered event')))
  })

  return EventStore.of({ getRoute, listRoutes, saveRoute, updateRoute, deleteRoute, accept, listPending, deletePending })
})

/** Route identifiers: the stored hash of a URL secret, fresh URL secrets, and the short id shown to people. */
export class RouteKeys {
  static readonly sha256Hex = sha256Hex
  static readonly newPathSegment = newPathSegment
  static readonly routeIdOf = routeIdOf
  static readonly ownerOf = ownerOf
  static readonly keyAt = keyAt
}

/** Routes, pending deliveries and delivery-id history for MCP events. */
export class EventStore extends Context.Service<
  EventStore,
  {
    readonly getRoute: (hash: string) => Effect.Effect<Option.Option<Route>, EventStoreFailure>
    readonly listRoutes: () => Effect.Effect<ReadonlyArray<Route>, EventStoreFailure>
    readonly saveRoute: (route: Route) => Effect.Effect<void, EventStoreFailure>
    readonly updateRoute: (hash: string, update: (route: Route) => Route) => Effect.Effect<Option.Option<Route>, EventStoreFailure>
    readonly deleteRoute: (hash: string) => Effect.Effect<void, EventStoreFailure>
    readonly accept: (input: {
      readonly route: Route
      readonly deliveryId: string
      readonly events: ReadonlyArray<InboundEvent>
      readonly cursor?: string | null | undefined
    }) => Effect.Effect<number, EventStoreFailure>
    readonly listPending: () => Effect.Effect<ReadonlyArray<PendingDelivery>, EventStoreFailure>
    readonly deletePending: (keys: ReadonlyArray<string>) => Effect.Effect<void, EventStoreFailure>
  }
>()('@dshfiles/mcp-events/EventStore') {
  static readonly layer = Layer.effect(EventStore, make).pipe(Layer.provide(PluginStorage.layerFor(NAMESPACE)))
}
