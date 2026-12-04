import { once } from 'node:events'
import http from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { Schema } from 'effect'
import { expect, test } from 'vitest'
import { createLinkServer } from '../src/link-server.js'

const listen = async (server: http.Server) => {
  const listening = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await listening
  return Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Number }))(server.address()).port
}

const close = async (server: http.Server) => {
  const closed = once(server, 'close')
  server.close()
  server.closeAllConnections()
  await closed
}

const nextRequest = (server: http.Server) =>
  new Promise<{ request: http.IncomingMessage; response: http.ServerResponse }>(resolve => {
    server.once('request', (request, response) => resolve({ request, response }))
  })

const connectionCount = (server: http.Server) =>
  new Promise<number>((resolve, reject) => server.getConnections((error, count) => (error ? reject(error) : resolve(count))))

const credential = 'a'.repeat(43)

const startLink = async (nativeCookie: () => Promise<string | undefined>) => {
  const native = http.createServer()
  const upstreamPort = await listen(native)
  const gateway = createLinkServer({
    upstreamPort,
    cookieName: 'dsh_link_test',
    authenticate: token => (token === credential ? { id: 'peer' } : undefined),
    redeem: async () => ({ ok: false, status: 400, reason: 'invalid', message: 'Not used by this test.' }),
    nativeCookie,
    nativeCookieRejected: () => undefined,
  })
  const port = await listen(gateway.server)
  const peer = http.request({
    host: '127.0.0.1',
    port,
    method: 'POST',
    path: '/api/session/list',
    headers: { cookie: `dsh_link_test=${credential}`, 'content-length': 0 },
    agent: false,
  })
  peer.on('error', () => undefined)
  const stop = async () => {
    peer.destroy()
    gateway.closeAll()
    await Promise.all([close(gateway.server), close(native)])
  }
  return { native, gateway, peer, stop }
}

test.for(['during cookie lookup', 'before headers', 'during the body'])('closes the native request when a linked peer disconnects %s', async phase => {
  let resolveCookie = (_cookie: string): void => undefined
  const delayedCookie = new Promise<string>(resolve => {
    resolveCookie = resolve
  })
  const link = await startLink(() => (phase === 'during cookie lookup' ? delayedCookie : Promise.resolve('native=test')))
  const nextDownstream = nextRequest(link.gateway.server)
  const nextUpstream = nextRequest(link.native)
  link.peer.end()
  try {
    if (phase === 'during cookie lookup') {
      const downstream = await nextDownstream
      const downstreamClosed = once(downstream.response, 'close')
      link.peer.destroy()
      await downstreamClosed
      resolveCookie('native=test')
      await sleep(100)
      expect(await connectionCount(link.native)).toBe(0)
      return
    }
    const [upstream, downstream] = await Promise.all([nextUpstream, nextDownstream])
    if (phase === 'during the body') {
      const peerResponse = once(link.peer, 'response')
      upstream.response.writeHead(200, { 'content-length': 1_000_000 })
      upstream.response.write('started')
      await peerResponse
    }
    const nativeClosed = once(upstream.request.socket, 'close', { signal: AbortSignal.timeout(1000) })
    const downstreamClosed = once(downstream.response, 'close')
    link.peer.destroy()
    await downstreamClosed
    await expect(nativeClosed).resolves.toEqual([false])
  } finally {
    await link.stop()
  }
})

test('aborts the peer response when the native response breaks mid-body', async () => {
  const link = await startLink(async () => 'native=test')
  const nextUpstream = nextRequest(link.native)
  const peerResponse = once(link.peer, 'response')
  link.peer.end()
  try {
    const upstream = await nextUpstream
    upstream.response.writeHead(200, { 'content-type': 'application/json', 'content-length': 1_000_000 })
    upstream.response.write('started')
    const [response] = await peerResponse
    const aborted = once(response, 'aborted', { signal: AbortSignal.timeout(1000) })
    upstream.request.socket.destroy()
    await expect(aborted).resolves.toEqual([])
  } finally {
    await link.stop()
  }
})
