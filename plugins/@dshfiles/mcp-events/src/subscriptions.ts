import { PluginApiError } from '@dshfiles/dshx/api'
import { DshxPlugin } from '@dshfiles/dshx/effect'
import { Clock, Context, Duration, Effect, Layer, Option, Queue, Schema } from 'effect'
import type { EventsStatus, RouteView } from './events-api.js'
import type { McpEventsConnection } from './mcp-wire.js'
import {
  canonicalJson,
  chooseDelivery,
  decodeListResult,
  decodeSubscribeResult,
  type DeliveryMode,
  type EventDescriptor,
  type SubscribeResult,
} from './protocol.js'
import { PublicUrl } from './public-url.js'
import { PushStreams } from './push.js'
import { Receiver } from './receiver.js'
import { describeWireError, failApi as fail, McpServers, type ServerConfig } from './servers.js'
import { EventsSettingsModel, type McpEventsSettings, McpEventsSettingsService } from './settings.js'
import { StandardWebhooks } from './standard-webhooks.js'
import { AgentInboxes } from './agent-inbox.js'
import { EventStore, type Route, type RouteOwner, RouteKeys } from './store.js'

const REFRESH_TICK = Duration.seconds(60)
const SETTLE_TICK = Duration.seconds(10)
const MIN_REFRESH_MARGIN_MS = 2 * 60_000
const PENDING_SETUP_LIMIT_MS = 5 * 60_000
const MAX_CATALOG_PAGES = 10
/** How long subscribe waits for a push stream's first answer before reporting it as connecting. */
const PUSH_CONFIRM_MS = 20_000

export const viewOf = (route: Route, publicUrl: string): RouteView => ({
  id: RouteKeys.routeIdOf(route),
  kind: route.kind,
  label: route.label,
  sessionId: route.sessionId,
  owner: RouteKeys.ownerOf(route),
  expiresAt: route.expiresAt ?? null,
  maxEvents: route.maxEvents ?? null,
  status: route.status,
  lastError: route.lastError,
  received: route.received,
  lastEventAt: route.lastEventAt,
  createdAt: route.createdAt,
  mcp:
    route.mcp === null
      ? null
      : {
          serverId: route.mcp.serverId,
          name: route.mcp.name,
          arguments: route.mcp.arguments,
          mode: route.mcp.mode ?? 'webhook',
          refreshBefore: route.mcp.refreshBefore,
          onCurrentPublicUrl:
            route.mcp.mode === 'push' ||
            (EventsSettingsModel.publicUrlProblem(publicUrl) === undefined &&
              EventsSettingsModel.callbackUrl(publicUrl, route.mcp.pathSegment) === route.mcp.callbackUrl),
        },
  webhook: route.webhook === null ? null : { adapter: route.webhook.adapter, requiresToken: route.webhook.tokenSha256 !== null },
})

/** Due when less than max(2 min, a fifth of the granted lifetime) remains. */
export const refreshDue = (input: { readonly refreshBefore: string | null; readonly lastRefreshAt: number | null; readonly now: number }): boolean => {
  if (input.refreshBefore === null) return false
  const deadline = Date.parse(input.refreshBefore)
  if (!Number.isFinite(deadline)) return true
  const lifetime = input.lastRefreshAt === null ? 0 : deadline - input.lastRefreshAt
  return deadline - input.now <= Math.max(MIN_REFRESH_MARGIN_MS, lifetime / 5)
}

const make = Effect.gen(function* () {
  const settingsService = yield* McpEventsSettingsService
  const store = yield* EventStore
  const servers = yield* McpServers
  const receiver = yield* Receiver
  const publicUrl = yield* PublicUrl
  const push = yield* PushStreams
  const inboxes = yield* AgentInboxes

  /** The settings with `publicUrl` replaced by the address callbacks really use (manual, or Public access). */
  const effectiveSettings = Effect.gen(function* () {
    const settings = yield* settingsService.get
    const resolved = yield* publicUrl.resolve(settings)
    return { settings: { ...settings, publicUrl: resolved.url }, resolved }
  })
  const serverOf = servers.find
  const connect = servers.connect

  const call = (connection: McpEventsConnection, serverId: string, publicUrl: string, method: string, params: Readonly<Record<string, Schema.Json>>) =>
    Effect.tryPromise({ try: signal => connection.request(method, params, signal), catch: error => describeWireError(serverId, error, publicUrl) }).pipe(
      Effect.withSpan(`mcp events ${method}`, { attributes: { 'dshx.mcp_events.server': serverId } }),
    )

  const subscribeRemote = Effect.fn('mcp events subscribe remote')(function* (input: {
    readonly server: ServerConfig
    readonly publicUrl: string
    readonly name: string
    readonly arguments: Readonly<Record<string, Schema.Json>>
    readonly url: string
    readonly secret: string
    readonly cursor: string | null
    readonly ttlMs: number | undefined
  }) {
    const connection = yield* connect(input.server)
    const base = {
      name: input.name,
      arguments: input.arguments,
      delivery: { mode: 'webhook', url: input.url, secret: input.secret },
      cursor: input.cursor,
    }
    // Omitted means the server's default lifetime; SEP-3415 gives `null` its own meaning (no expiry).
    const params = input.ttlMs === undefined ? base : { ...base, ttlMs: input.ttlMs }
    const result = yield* call(connection, input.server.id, input.publicUrl, 'events/subscribe', params)
    const decoded = decodeSubscribeResult(result)
    if (Option.isNone(decoded))
      return yield* fail(`MCP server ${input.server.id} answered events/subscribe without a subscription id.`, 'mcp-events-bad-response')
    return decoded.value satisfies SubscribeResult
  })

  const unsubscribeRemote = Effect.fn('mcp events unsubscribe remote')(function* (input: {
    readonly server: ServerConfig
    readonly publicUrl: string
    readonly name: string
    readonly arguments: Readonly<Record<string, Schema.Json>>
    readonly url: string
  }) {
    const connection = yield* connect(input.server)
    yield* call(connection, input.server.id, input.publicUrl, 'events/unsubscribe', {
      name: input.name,
      arguments: input.arguments,
      delivery: { mode: 'webhook', url: input.url },
    })
  })

  const requireReceiver = Effect.fn('mcp events require receiver')(function* (settings: McpEventsSettings, note: string | null) {
    const problem = EventsSettingsModel.publicUrlProblem(settings.publicUrl)
    if (problem !== undefined) return yield* fail(note === null ? problem : `${problem} Public access says: ${note}`, 'mcp-events-public-url')
    const listening = yield* receiver.status
    if (listening.state !== 'listening')
      return yield* fail(
        `The event receiver is not listening (${listening.state}${listening.message === null ? '' : `: ${listening.message}`}).`,
        'mcp-events-receiver-down',
      )
  })

  const listEvents = Effect.fn('mcp events list')(function* (settings: McpEventsSettings, serverId: string) {
    const server = yield* serverOf(settings, serverId)
    const connection = yield* connect(server)
    const events: EventDescriptor[] = []
    let cursor: string | undefined
    for (let page = 0; page < MAX_CATALOG_PAGES; page++) {
      const result = yield* call(connection, serverId, settings.publicUrl, 'events/list', cursor === undefined ? {} : { cursor })
      const decoded = decodeListResult(result)
      if (Option.isNone(decoded)) return yield* fail(`MCP server ${serverId} answered events/list with an unreadable catalog.`, 'mcp-events-bad-response')
      events.push(...decoded.value.events)
      const next = decoded.value.nextCursor
      if (next === undefined || next === null || next === cursor) break
      cursor = next
    }
    return events
  })

  const catalog = Effect.fn('mcp events catalog')(function* (serverId: string) {
    const { settings } = yield* effectiveSettings
    const events = yield* listEvents(settings, serverId)
    return {
      serverId,
      events: events.map(event => ({
        name: event.name,
        description: event.description ?? null,
        webhook: event.delivery === undefined || event.delivery.includes('webhook'),
        push: event.delivery?.includes('push') === true,
        willUse: chooseDelivery(event.delivery, settings.preferPush) ?? null,
        inputSchema: event.inputSchema ?? null,
        payloadSchema: event.payloadSchema ?? null,
      })),
    }
  })

  /** Which mode a new subscription uses: from the server's catalog entry and the preferPush setting. */
  const modeFor = Effect.fn('mcp events choose mode')(function* (settings: McpEventsSettings, serverId: string, name: string) {
    const events = yield* listEvents(settings, serverId)
    const descriptor = events.find(event => event.name === name)
    if (descriptor === undefined)
      return yield* fail(`MCP server ${serverId} has no event named "${name}". List its events with mcp_events_catalog.`, 'mcp-events-not-found')
    const mode = chooseDelivery(descriptor.delivery, settings.preferPush)
    if (mode === undefined)
      return yield* fail(
        `MCP server ${serverId} offers "${name}" only by ${(descriptor.delivery ?? []).join(', ') || 'no mode'}; DSH receives push and webhook deliveries.`,
        'mcp-events-unsupported',
      )
    return mode satisfies DeliveryMode
  })

  const subscribe = Effect.fn('mcp events subscribe')(function* (input: {
    readonly serverId: string
    readonly name: string
    readonly arguments: Readonly<Record<string, Schema.Json>>
    readonly owner: RouteOwner
    readonly label: string | undefined
    readonly ttlMs: number | undefined
    readonly expiresInMs: number | undefined
    readonly maxEvents: number | undefined
  }) {
    const { settings, resolved } = yield* effectiveSettings
    if (input.owner.kind === 'agent') {
      yield* inboxes.requireAgent(input.owner.handle)
      if (input.owner.routing === 'per-key' && (input.owner.keyPath === null || !input.owner.keyPath.startsWith('/')))
        return yield* fail('per-key routing needs keyPath, a JSON Pointer into the event data such as "/channelId".', 'mcp-events-key-path')
    }
    const ownerKey = canonicalJson(input.owner)
    const server = yield* serverOf(settings, input.serverId)
    const argumentsKey = canonicalJson(input.arguments)
    const existing = (yield* store.listRoutes()).find(
      route =>
        route.mcp !== null &&
        route.status !== 'failed' &&
        canonicalJson(RouteKeys.ownerOf(route)) === ownerKey &&
        route.mcp.serverId === input.serverId &&
        route.mcp.name === input.name &&
        canonicalJson(route.mcp.arguments) === argumentsKey,
    )
    if (existing !== undefined) return { route: viewOf(existing, settings.publicUrl), created: false }
    const mode = yield* modeFor(settings, input.serverId, input.name)
    if (mode === 'webhook') yield* requireReceiver(settings, resolved.note)
    const pathSegment = RouteKeys.newPathSegment()
    const hash = RouteKeys.sha256Hex(pathSegment)
    const secret = mode === 'webhook' ? StandardWebhooks.generateSecret() : ''
    const url = mode === 'webhook' ? EventsSettingsModel.callbackUrl(settings.publicUrl, pathSegment) : ''
    const now = yield* Clock.currentTimeMillis
    const base: Route = {
      hash,
      kind: 'mcp-events',
      label: input.label ?? `${input.serverId} ${input.name}`,
      sessionId: input.owner.kind === 'thread' ? input.owner.sessionId : '',
      owner: input.owner,
      createdAt: now,
      status: 'pending',
      lastError: null,
      lastEventAt: null,
      received: 0,
      mcp: {
        serverId: server.id,
        serverUrl: server.url,
        name: input.name,
        arguments: input.arguments,
        mode,
        secret,
        pathSegment,
        callbackUrl: url,
        subscriptionId: null,
        refreshBefore: null,
        cursor: null,
        lastRefreshAt: null,
      },
      webhook: null,
    }
    const withExpiry: Route = input.expiresInMs === undefined ? base : { ...base, expiresAt: now + input.expiresInMs }
    const pending: Route = input.maxEvents === undefined ? withExpiry : { ...withExpiry, maxEvents: input.maxEvents }
    // Stored first: the server's verification challenge (webhook) or first frame (push) arrives before we return.
    yield* store.saveRoute(pending)
    if (mode === 'push') {
      const outcome = yield* push.start(hash, PUSH_CONFIRM_MS)
      if (outcome?.kind === 'failed') {
        yield* push.stop(hash)
        yield* store.deleteRoute(hash)
        return yield* fail(`MCP server ${input.serverId} did not open the push stream: ${outcome.message}`, 'mcp-events-push-failed')
      }
      const current = yield* store.getRoute(hash)
      return {
        route: viewOf(
          Option.getOrElse(current, () => pending),
          settings.publicUrl,
        ),
        created: true,
      }
    }
    const result = yield* subscribeRemote({
      server,
      publicUrl: settings.publicUrl,
      name: input.name,
      arguments: input.arguments,
      url,
      secret,
      cursor: null,
      ttlMs: input.ttlMs,
    }).pipe(Effect.tapError(() => store.deleteRoute(hash).pipe(Effect.ignore)))
    const refreshedAt = yield* Clock.currentTimeMillis
    const active = yield* store.updateRoute(hash, route => ({
      ...route,
      status: 'active',
      mcp:
        route.mcp === null
          ? null
          : {
              ...route.mcp,
              subscriptionId: result.id,
              refreshBefore: result.refreshBefore ?? null,
              cursor: result.cursor ?? route.mcp.cursor,
              lastRefreshAt: refreshedAt,
            },
    }))
    return {
      route: viewOf(
        Option.getOrElse(active, () => pending),
        settings.publicUrl,
      ),
      created: true,
    }
  })

  /** A notice the bound thread should see, e.g. that a subscription expired; delivered like an event. */
  const notify = Effect.fn('mcp events notify')(function* (route: Route, text: string) {
    const now = yield* Clock.currentTimeMillis
    yield* store.accept({
      route,
      deliveryId: `notice:${String(now)}`,
      events: [
        {
          eventId: `notice:${route.hash.slice(0, 8)}:${String(now)}`,
          name: 'mcp-events.notice',
          timestamp: new Date(now).toISOString(),
          kind: 'notice',
          data: { notice: text },
        },
      ],
    })
    // Wake the deliverer now instead of at its next retry tick.
    yield* Queue.offer(receiver.arrivals, undefined)
  })

  /** Refresh one subscription: renew before expiry, and move it when the public URL changed. */
  const refreshOne = Effect.fn('mcp events refresh')(function* (route: Route, settings: McpEventsSettings, now: number) {
    const mcp = route.mcp
    if (mcp === null) return
    const desired =
      EventsSettingsModel.publicUrlProblem(settings.publicUrl) === undefined
        ? EventsSettingsModel.callbackUrl(settings.publicUrl, mcp.pathSegment)
        : mcp.callbackUrl
    const moved = desired !== mcp.callbackUrl
    if (!moved && !refreshDue({ refreshBefore: mcp.refreshBefore, lastRefreshAt: mcp.lastRefreshAt, now })) return
    const server = settings.servers.find(entry => entry.id === mcp.serverId)
    const attempt = Effect.gen(function* () {
      if (server === undefined) return yield* fail(`MCP server ${mcp.serverId} is no longer configured in Settings › MCP events.`, 'mcp-events-unknown-server')
      const result = yield* subscribeRemote({
        server,
        publicUrl: settings.publicUrl,
        name: mcp.name,
        arguments: mcp.arguments,
        url: desired,
        secret: mcp.secret,
        cursor: mcp.cursor,
        ttlMs: undefined,
      })
      if (moved)
        yield* unsubscribeRemote({ server, publicUrl: settings.publicUrl, name: mcp.name, arguments: mcp.arguments, url: mcp.callbackUrl }).pipe(Effect.ignore)
      const refreshedAt = yield* Clock.currentTimeMillis
      yield* store.updateRoute(route.hash, current => ({
        ...current,
        status: 'active',
        lastError: null,
        mcp:
          current.mcp === null
            ? null
            : {
                ...current.mcp,
                callbackUrl: desired,
                subscriptionId: result.id,
                refreshBefore: result.refreshBefore ?? null,
                cursor: result.cursor ?? current.mcp.cursor,
                lastRefreshAt: refreshedAt,
              },
      }))
    })
    yield* attempt.pipe(
      Effect.catch(error =>
        Effect.gen(function* () {
          const expired = mcp.refreshBefore !== null && Date.parse(mcp.refreshBefore) <= now
          const message = error instanceof PluginApiError ? error.message : String(error)
          yield* store.updateRoute(route.hash, current => ({ ...current, lastError: message.slice(0, 400), status: expired ? 'failed' : current.status }))
          if (expired && route.status !== 'failed')
            yield* notify(
              route,
              `The ${mcp.name} subscription on ${mcp.serverId} expired and could not be renewed: ${message.slice(0, 300)} It is retried every minute; mcp_events_status shows its state.`,
            )
        }),
      ),
    )
  })

  const refreshAll = Effect.gen(function* () {
    const { settings } = yield* effectiveSettings
    const now = yield* Clock.currentTimeMillis
    for (const route of yield* store.listRoutes()) {
      // Push routes renew themselves by staying connected (PushStreams).
      if (route.mcp === null || route.mcp.mode === 'push') continue
      if (route.status === 'pending' && now - route.createdAt > PENDING_SETUP_LIMIT_MS) {
        yield* store.updateRoute(route.hash, current => ({
          ...current,
          status: 'failed',
          lastError: 'Setup was interrupted before the server confirmed it. Subscribe again.',
        }))
        continue
      }
      if (route.status === 'pending') continue
      // A failed route keeps retrying: a server back online, or a fixed tunnel, revives it.
      yield* refreshOne(route, settings, now)
    }
  }).pipe(
    Effect.catchCause(cause => Effect.logWarning('mcp-events refresh pass failed; the next pass retries', cause)),
    Effect.withSpan('mcp events refresh pass'),
  )

  yield* DshxPlugin.worker(Effect.andThen(Effect.sleep(Duration.seconds(5)), Effect.forever(Effect.andThen(refreshAll, Effect.sleep(REFRESH_TICK)))))

  const findRoute = Effect.fn('mcp events find route')(function* (routeId: string) {
    return (yield* store.listRoutes()).find(route => RouteKeys.routeIdOf(route) === routeId)
  })

  const remove = Effect.fn('mcp events remove')(function* (routeId: string) {
    const route = yield* findRoute(routeId)
    if (route === undefined) return { removed: false, remote: 'not-applicable' as const, message: null }
    const { settings } = yield* effectiveSettings
    let remote: 'unsubscribed' | 'not-applicable' | 'failed' = 'not-applicable'
    let message: string | null = null
    const mcp = route.mcp
    if (mcp !== null && mcp.mode === 'push') {
      // Closing the stream is the unsubscribe (SEP-3415: cancelling the request ends the subscription).
      yield* push.stop(route.hash)
      remote = 'unsubscribed'
    } else if (mcp !== null && mcp.subscriptionId !== null) {
      const server = settings.servers.find(entry => entry.id === mcp.serverId)
      const outcome = yield* Effect.result(
        server === undefined
          ? fail(`MCP server ${mcp.serverId} is no longer configured.`, 'mcp-events-unknown-server')
          : unsubscribeRemote({ server, publicUrl: settings.publicUrl, name: mcp.name, arguments: mcp.arguments, url: mcp.callbackUrl }),
      )
      if (outcome._tag === 'Success') remote = 'unsubscribed'
      else {
        remote = 'failed'
        message = outcome.failure.message
      }
    }
    // Deleting the route makes its URL answer 410 Gone, which stops a sender even when unsubscribe failed.
    yield* store.deleteRoute(route.hash)
    return { removed: true, remote, message }
  })

  /** "Until settled": a route past its expiry, or that received its maximum, removes itself and tells its owner why. */
  const settleAll = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    for (const route of yield* store.listRoutes()) {
      const expired = route.expiresAt !== undefined && route.expiresAt <= now
      const full = route.maxEvents !== undefined && route.received >= route.maxEvents
      if (!expired && !full) continue
      const why = expired ? 'it reached its end time' : `it received its ${String(route.maxEvents)} event(s)`
      yield* notify(route, `The subscription "${route.label}" ended because ${why}. Subscribe again if it should continue.`)
      yield* remove(RouteKeys.routeIdOf(route))
    }
  }).pipe(
    Effect.catchCause(cause => Effect.logWarning('mcp-events settle pass failed; the next pass retries', cause)),
    Effect.withSpan('mcp events settle pass'),
  )
  yield* DshxPlugin.worker(Effect.forever(Effect.andThen(Effect.sleep(SETTLE_TICK), settleAll)))

  const liveInboxes = Effect.gen(function* () {
    const existing = new Set((yield* inboxes.choices).map(agent => agent.handle))
    return (yield* inboxes.list).filter(state => existing.has(state.handle))
  })

  const status = Effect.fn('mcp events status')(function* () {
    const { settings, resolved } = yield* effectiveSettings
    const routes = yield* store.listRoutes()
    const pending = yield* store.listPending()
    return {
      publicUrl: settings.publicUrl,
      publicUrlProblem:
        EventsSettingsModel.publicUrlProblem(settings.publicUrl) === undefined
          ? null
          : (resolved.note ?? EventsSettingsModel.publicUrlProblem(settings.publicUrl) ?? null),
      publicUrlSource: resolved.source,
      publicUrlNote: resolved.note,
      listen: yield* receiver.status,
      servers: settings.servers.map(server => ({ id: server.id, url: server.url, hasToken: server.token.trim() !== '' })),
      routes: routes.map(route => viewOf(route, settings.publicUrl)),
      // Agents deleted in Agents keep their stored inbox state (threads stay), but they no longer listen: hide them.
      agents: (yield* liveInboxes).map(state => ({
        handle: state.handle,
        inbox: state.inbox?.sessionId ?? null,
        previousInboxes: state.previousInboxes,
        keyedThreads: Object.entries(state.keyed).map(([key, ref]) => ({ key, sessionId: ref.sessionId })),
      })),
      pendingEvents: pending.length,
    } satisfies EventsStatus
  })

  return Subscriptions.of({ catalog, subscribe, remove, status, refreshAll })
})

/** MCP Events subscriptions: creating, renewing, moving and removing them. */
export class Subscriptions extends Context.Service<
  Subscriptions,
  {
    readonly catalog: (serverId: string) => Effect.Effect<
      {
        readonly serverId: string
        readonly events: ReadonlyArray<{
          readonly name: string
          readonly description: string | null
          readonly webhook: boolean
          readonly push: boolean
          readonly willUse: DeliveryMode | null
          readonly inputSchema: Readonly<Record<string, Schema.Json>> | null
          readonly payloadSchema: Readonly<Record<string, Schema.Json>> | null
        }>
      },
      unknown
    >
    readonly subscribe: (input: {
      readonly serverId: string
      readonly name: string
      readonly arguments: Readonly<Record<string, Schema.Json>>
      readonly owner: RouteOwner
      readonly label: string | undefined
      readonly ttlMs: number | undefined
      readonly expiresInMs: number | undefined
      readonly maxEvents: number | undefined
    }) => Effect.Effect<{ readonly route: RouteView; readonly created: boolean }, unknown>
    readonly remove: (
      routeId: string,
    ) => Effect.Effect<{ readonly removed: boolean; readonly remote: 'unsubscribed' | 'not-applicable' | 'failed'; readonly message: string | null }, unknown>
    readonly status: () => Effect.Effect<EventsStatus, unknown>
    readonly refreshAll: Effect.Effect<void>
  }
>()('@dshfiles/mcp-events/Subscriptions') {
  static readonly layer = Layer.effect(Subscriptions, make)
}
