import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, request as httpRequest, type Server, type ServerResponse } from 'node:http'
import { DshxPlugin } from '@dshfiles/dshx/effect'
import { Clock, Context, Duration, Effect, FiberHandle, FiberSet, Layer, Ref, Schedule, Schema, Stream, SubscriptionRef } from 'effect'
import type { PublicAccessStatus } from './api.js'
import { type PublicAccessSettings, PublicAccessSettingsService } from './settings.js'

const PORT_RETRY_SECONDS = 10
/** The probe path: answers the router's nonce, so a probe proves the public URL reaches this router. */
export const PROBE_PATH = '/.well-known/dsh-public-access'
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'host'])

export type RouterStatus = PublicAccessStatus['router']
export type RouteEntry = PublicAccessStatus['routes'][number]

class PortInUse extends Schema.TaggedError<PortInUse>()('PortInUse', { port: Schema.Number, cause: Schema.optional(Schema.Defect()) }) {
  override get message(): string {
    return `Port ${String(this.port)} on 127.0.0.1 is already in use. Choose another router port in Settings › Public access, or stop what uses it; retrying every ${String(PORT_RETRY_SECONDS)} s.`
  }
}

class ListenFailed extends Schema.TaggedError<ListenFailed>()('ListenFailed', {
  port: Schema.Number,
  reason: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `The public router could not listen on 127.0.0.1:${String(this.port)}: ${this.reason}. Change the router port in Settings › Public access.`
  }
}

const HOST = '127.0.0.1'

const listen = (port: number, onRequest: (request: IncomingMessage, response: ServerResponse) => void) =>
  Effect.callback<Server, PortInUse | ListenFailed>(resume => {
    const server = createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, onRequest)
    server.once('error', (error: NodeJS.ErrnoException) =>
      resume(
        Effect.fail(
          error.code === 'EADDRINUSE' ? new PortInUse({ port, cause: error }) : new ListenFailed({ port, reason: error.message.slice(0, 200), cause: error }),
        ),
      ),
    )
    server.listen({ host: HOST, port, exclusive: true }, () => resume(Effect.succeed(server)))
    return Effect.sync(() => server.close())
  })

const close = (server: Server) =>
  Effect.callback<void>(resume => {
    server.closeAllConnections()
    server.close(() => resume(Effect.void))
  })

const reply = (response: ServerResponse, status: number, body: string, type = 'application/json') => {
  if (response.headersSent) return
  response.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'content-length': String(Buffer.byteLength(body)) }).end(body)
}

/** The longest registered prefix that owns `path` (`/hooks` owns `/hooks` and `/hooks/…`, not `/hooksx`). */
const routeFor = (routes: ReadonlyArray<RouteEntry>, path: string, now: number): RouteEntry | undefined =>
  routes
    .filter(route => route.expiresAt > now && (path === route.prefix || path.startsWith(`${route.prefix}/`)))
    .sort((left, right) => right.prefix.length - left.prefix.length)[0]

/** Stream the request to the target and the answer back; the path is kept, hop-by-hop headers are dropped. */
const forward = (request: IncomingMessage, response: ServerResponse, target: string) =>
  Effect.callback<void>(resume => {
    const url = new URL(request.url ?? '/', target)
    const headers: Record<string, string | string[]> = {}
    for (const [name, value] of Object.entries(request.headers)) if (value !== undefined && !HOP_BY_HOP.has(name)) headers[name] = value
    headers['x-forwarded-host'] = request.headers.host ?? ''
    headers['x-forwarded-proto'] = 'https'
    const upstream = httpRequest(url, { method: request.method ?? 'GET', headers, timeout: 30_000 }, answer => {
      const answerHeaders: Record<string, string | string[]> = {}
      for (const [name, value] of Object.entries(answer.headers)) if (value !== undefined && !HOP_BY_HOP.has(name)) answerHeaders[name] = value
      response.writeHead(answer.statusCode ?? 502, answerHeaders)
      answer.pipe(response)
      answer.once('end', () => resume(Effect.void))
      answer.once('error', () => resume(Effect.void))
    })
    upstream.once('timeout', () => upstream.destroy(new Error('upstream timeout')))
    upstream.once('error', () => {
      reply(response, 502, JSON.stringify({ error: 'The local service behind this route did not answer.' }))
      resume(Effect.void)
    })
    request.pipe(upstream)
    return Effect.sync(() => upstream.destroy())
  })

/**
 * The public router: the only listener any tunnel points at. It answers the probe and forwards registered prefixes
 * to their loopback services; every other path gets 404, so nothing else of DSH is ever published.
 */
export class Router extends Context.Service<
  Router,
  {
    readonly status: Effect.Effect<RouterStatus>
    readonly changes: Stream.Stream<RouterStatus>
    readonly routes: Effect.Effect<ReadonlyArray<RouteEntry>>
    readonly expose: (input: { readonly prefix: string; readonly target: string; readonly owner: string; readonly leaseMs: number }) => Effect.Effect<void>
    readonly withdraw: (input: { readonly prefix: string; readonly owner: string }) => Effect.Effect<void>
    /** The per-process nonce the probe path answers with. */
    readonly nonce: string
  }
>()('@dshfiles/public-access/Router') {
  static readonly layer = Layer.effect(
    Router,
    Effect.gen(function* () {
      const settings = yield* PublicAccessSettingsService
      const nonce = randomBytes(24).toString('base64url')
      const routes = yield* Ref.make<ReadonlyArray<RouteEntry>>([])
      const portOf = (value: PublicAccessSettings) => value.port
      const initial = portOf(yield* settings.get)
      const status = yield* SubscriptionRef.make<RouterStatus>({ state: 'starting', host: HOST, port: null, message: null })
      const setStatus = (patch: Partial<RouterStatus>) => SubscriptionRef.update(status, current => ({ ...current, ...patch }))
      const server = yield* FiberHandle.make()

      const answer = (request: IncomingMessage, response: ServerResponse) =>
        Effect.gen(function* () {
          const path = new URL(request.url ?? '/', 'http://router').pathname
          if (path === PROBE_PATH) return reply(response, 200, nonce, 'text/plain')
          const now = yield* Clock.currentTimeMillis
          const route = routeFor(yield* Ref.get(routes), path, now)
          yield* Effect.annotateCurrentSpan({ 'dshx.public_access.routed': route !== undefined, 'dshx.public_access.prefix': route?.prefix ?? '' })
          if (route === undefined) return reply(response, 404, JSON.stringify({ error: 'Not found.' }))
          yield* forward(request, response, route.target)
        }).pipe(Effect.withSpan('public access route', { kind: 'server', root: true }))

      const bind = (port: number) =>
        Effect.scoped(
          Effect.gen(function* () {
            const run = yield* FiberSet.makeRuntime<never>()
            const bound = yield* Effect.acquireRelease(
              listen(port, (request, response) => {
                run(answer(request, response))
              }),
              close,
            )
            const address = bound.address()
            yield* setStatus({ state: 'listening', port: typeof address === 'object' && address !== null ? address.port : port, message: null })
            return yield* Effect.never
          }),
        )

      const serve = (port: number) =>
        setStatus({ state: 'starting', port: null, message: null }).pipe(
          Effect.andThen(bind(port)),
          Effect.tapError(error => (error._tag === 'PortInUse' ? setStatus({ state: 'port-in-use', message: error.message }) : Effect.void)),
          Effect.retry({ while: error => error._tag === 'PortInUse', schedule: Schedule.spaced(Duration.seconds(PORT_RETRY_SECONDS)) }),
          Effect.catch(error => setStatus({ state: 'failed', message: error.message })),
        )

      yield* FiberHandle.run(server, serve(initial))
      yield* DshxPlugin.worker(
        settings.changes.pipe(
          Stream.map(portOf),
          Stream.changes,
          Stream.drop(1),
          Stream.runForEach(port => Effect.andThen(FiberHandle.clear(server), FiberHandle.run(server, serve(port)))),
        ),
      )

      const expose = Effect.fn('public access expose')(function* (input: {
        readonly prefix: string
        readonly target: string
        readonly owner: string
        readonly leaseMs: number
      }) {
        const now = yield* Clock.currentTimeMillis
        const entry: RouteEntry = { prefix: input.prefix, owner: input.owner, target: input.target, expiresAt: now + input.leaseMs }
        yield* Ref.update(routes, current => [...current.filter(route => route.prefix !== input.prefix && route.expiresAt > now), entry])
      })

      const withdraw = Effect.fn('public access withdraw')(function* (input: { readonly prefix: string; readonly owner: string }) {
        yield* Ref.update(routes, current => current.filter(route => !(route.prefix === input.prefix && route.owner === input.owner)))
      })

      const liveRoutes = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        return (yield* Ref.get(routes)).filter(route => route.expiresAt > now)
      })

      return Router.of({ status: SubscriptionRef.get(status), changes: SubscriptionRef.changes(status), routes: liveRoutes, expose, withdraw, nonce })
    }),
  )
}

export const RouterModel = { routeFor }
