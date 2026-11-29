import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { DshxPlugin } from '@dshfiles/dshx/effect'
import { Cause, Clock, Context, Duration, Effect, FiberHandle, FiberSet, Layer, Option, Queue, Schedule, Schema, Stream, SubscriptionRef } from 'effect'
import type { ListenStatus } from './events-api.js'
import { adapterFor, type InboundOutcome } from './inbound-adapters.js'
import { MAX_WEBHOOK_BODY_BYTES } from './protocol.js'
import { EventsSettingsModel, type ListenConfig, McpEventsSettingsService } from './settings.js'
import { EventStore, RouteKeys } from './store.js'

const PORT_RETRY_SECONDS = 10
const HOOK_PATH = /\/hooks\/([A-Za-z0-9_-]{32,128})$/

class PortInUse extends Schema.TaggedError<PortInUse>()('PortInUse', { host: Schema.String, port: Schema.Number, cause: Schema.optional(Schema.Defect()) }) {
  override get message(): string {
    return `Port ${String(this.port)} on ${this.host} is already in use. Choose another port in Settings › MCP events, or stop what uses it; retrying every ${String(PORT_RETRY_SECONDS)} s.`
  }
}

class ListenFailed extends Schema.TaggedError<ListenFailed>()('ListenFailed', {
  host: Schema.String,
  port: Schema.Number,
  reason: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `The event receiver could not listen on ${this.host}:${String(this.port)}: ${this.reason}. Change the address or port in Settings › MCP events.`
  }
}

class BodyRefused extends Schema.TaggedError<BodyRefused>()('BodyRefused', { status: Schema.Number, reason: Schema.String }) {}

const listen = (config: ListenConfig, onRequest: (request: IncomingMessage, response: ServerResponse) => void) =>
  Effect.callback<Server, PortInUse | ListenFailed>(resume => {
    const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, onRequest)
    server.once('error', (error: NodeJS.ErrnoException) =>
      resume(
        Effect.fail(
          error.code === 'EADDRINUSE'
            ? new PortInUse({ host: config.host, port: config.port, cause: error })
            : new ListenFailed({ host: config.host, port: config.port, reason: error.message.slice(0, 200), cause: error }),
        ),
      ),
    )
    server.listen({ host: config.host, port: config.port, exclusive: true }, () => resume(Effect.succeed(server)))
    return Effect.sync(() => server.close())
  })

const close = (server: Server) =>
  Effect.callback<void>(resume => {
    server.closeAllConnections()
    server.close(() => resume(Effect.void))
  })

const readBody = (request: IncomingMessage) =>
  Effect.callback<Buffer, BodyRefused>(resume => {
    const declared = Number(request.headers['content-length'] ?? '0')
    if (declared > MAX_WEBHOOK_BODY_BYTES) {
      resume(Effect.fail(new BodyRefused({ status: 413, reason: 'The body is over 256 KiB.' })))
      return
    }
    const chunks: Buffer[] = []
    let size = 0
    const onData = (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_WEBHOOK_BODY_BYTES) {
        resume(Effect.fail(new BodyRefused({ status: 413, reason: 'The body is over 256 KiB.' })))
        request.destroy()
        return
      }
      chunks.push(chunk)
    }
    const onEnd = () => resume(Effect.succeed(Buffer.concat(chunks)))
    const onError = () => resume(Effect.fail(new BodyRefused({ status: 400, reason: 'The body could not be read.' })))
    request.on('data', onData)
    request.on('end', onEnd)
    request.on('error', onError)
    return Effect.sync(() => {
      request.off('data', onData)
      request.off('end', onEnd)
      request.off('error', onError)
    })
  })

const respond = (response: ServerResponse, status: number, body: Readonly<Record<string, Schema.Json>>) => {
  if (response.headersSent) return
  const text = JSON.stringify(body)
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-length': String(Buffer.byteLength(text)) }).end(text)
}

/**
 * The public-facing HTTP listener. It serves only `POST …/hooks/<secret>` (and `GET /healthz` for tunnel checks):
 * nothing else of DSH is reachable through it. An event is answered 2xx only after it is durably stored.
 */
export class Receiver extends Context.Service<
  Receiver,
  {
    readonly status: Effect.Effect<ListenStatus>
    /** Signals the delivery worker that new events are stored. */
    readonly arrivals: Queue.Queue<void>
  }
>()('@dshfiles/mcp-events/Receiver') {
  static readonly layer = Layer.effect(
    Receiver,
    Effect.gen(function* () {
      const settings = yield* McpEventsSettingsService
      const store = yield* EventStore
      const initial = EventsSettingsModel.listenConfigOf(yield* settings.get)
      const arrivals = yield* Queue.sliding<void>(1)
      const listenStatus = yield* SubscriptionRef.make<ListenStatus>({
        state: 'starting',
        host: initial.host,
        configuredPort: initial.port,
        boundPort: null,
        message: null,
      })
      const setStatus = (patch: Partial<ListenStatus>) => SubscriptionRef.update(listenStatus, current => ({ ...current, ...patch }))
      const server = yield* FiberHandle.make()

      const outcomeOf = Effect.fnUntraced(function* (request: IncomingMessage) {
        const path = new URL(request.url ?? '/', 'http://receiver').pathname
        const segment = HOOK_PATH.exec(path)?.[1]
        if (segment === undefined) return yield* new BodyRefused({ status: 404, reason: 'Not an event route.' })
        if (request.method !== 'POST') return yield* new BodyRefused({ status: 405, reason: 'Use POST.' })
        const routeHash = RouteKeys.sha256Hex(segment)
        const route = yield* store.getRoute(routeHash)
        // 410 tells a well-behaved sender to stop retrying this URL for good.
        if (Option.isNone(route)) return yield* new BodyRefused({ status: 410, reason: 'This event route no longer exists.' })
        const adapter = adapterFor(route.value)
        if (adapter === undefined) return yield* new BodyRefused({ status: 410, reason: 'This route’s adapter is not available.' })
        const body = yield* readBody(request)
        const nowSeconds = Math.floor((yield* Clock.currentTimeMillis) / 1000)
        const outcome: InboundOutcome = adapter.handle(route.value, { headers: request.headers, body, nowSeconds })
        yield* Effect.annotateCurrentSpan({
          'dshx.mcp_events.adapter': adapter.id,
          'dshx.mcp_events.outcome': outcome.kind === 'reply' ? outcome.reason : 'accept',
        })
        if (outcome.kind === 'reply') return { status: outcome.status, body: outcome.body ?? {} }
        const stored = yield* store.accept({
          route: route.value,
          deliveryId: outcome.deliveryId,
          events: outcome.events,
          cursor: outcome.cursor,
        })
        if (outcome.terminated !== undefined) {
          const reason = outcome.terminated
          yield* store.updateRoute(routeHash, current => ({ ...current, status: 'failed', lastError: `Ended by the server: ${reason}` }))
        }
        yield* Effect.annotateCurrentSpan('dshx.mcp_events.stored', stored)
        if (stored > 0) yield* Queue.offer(arrivals, undefined)
        return { status: 200, body: { accepted: stored } }
      })

      const answer = (request: IncomingMessage, response: ServerResponse) => {
        const path = new URL(request.url ?? '/', 'http://receiver').pathname
        if (request.method === 'GET' && path.endsWith('/healthz')) return Effect.sync(() => respond(response, 200, { ok: true }))
        return outcomeOf(request).pipe(
          Effect.withSpan('mcp events receive', { kind: 'server', root: true }),
          Effect.flatMap(result => Effect.sync(() => respond(response, result.status, result.body))),
          Effect.catchTag('BodyRefused', error => Effect.sync(() => respond(response, error.status, { error: error.reason }))),
          Effect.catchCause(cause =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : Effect.logWarning('mcp-events receiver could not store a delivery', cause).pipe(
                  // 503 makes the sender retry; nothing was acknowledged.
                  Effect.andThen(Effect.sync(() => respond(response, 503, { error: 'The receiver could not store this delivery; retry.' }))),
                ),
          ),
        )
      }

      const bind = (config: ListenConfig) =>
        Effect.scoped(
          Effect.gen(function* () {
            const run = yield* FiberSet.makeRuntime<never>()
            const bound = yield* Effect.acquireRelease(
              listen(config, (request, response) => {
                run(answer(request, response))
              }),
              close,
            )
            const address = bound.address()
            yield* setStatus({ state: 'listening', boundPort: typeof address === 'object' && address !== null ? address.port : config.port, message: null })
            return yield* Effect.never
          }),
        )

      const serve = Effect.fnUntraced(function* (config: ListenConfig) {
        const base = { host: config.host, configuredPort: config.port, boundPort: null }
        if (!EventsSettingsModel.isLoopbackHost(config.host) && !config.allowNonLoopback)
          return yield* setStatus({
            ...base,
            state: 'failed',
            message: `Listening on ${config.host} needs “Allow non-loopback” in Settings › MCP events; or keep 127.0.0.1 and point the tunnel at it.`,
          })
        yield* setStatus({ ...base, state: 'starting', message: null })
        yield* bind(config).pipe(
          Effect.tapError(error => (error._tag === 'PortInUse' ? setStatus({ state: 'port-in-use', message: error.message }) : Effect.void)),
          Effect.retry({ while: error => error._tag === 'PortInUse', schedule: Schedule.spaced(Duration.seconds(PORT_RETRY_SECONDS)) }),
          Effect.catch(error => setStatus({ state: 'failed', message: error.message })),
        )
      })

      yield* DshxPlugin.worker(
        settings.changes.pipe(
          Stream.map(EventsSettingsModel.listenConfigOf),
          Stream.changesWith(EventsSettingsModel.sameListenConfig),
          Stream.runForEach(config => Effect.andThen(FiberHandle.clear(server), FiberHandle.run(server, serve(config)))),
        ),
      )

      return Receiver.of({ status: SubscriptionRef.get(listenStatus), arrivals })
    }),
  )
}
