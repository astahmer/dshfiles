import { once } from 'node:events'
import http from 'node:http'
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

test.for(['before headers', 'during the body'])('closes the native request when a linked peer disconnects %s', async phase => {
  const native = http.createServer()
  const upstreamPort = await listen(native)
  const credential = 'a'.repeat(43)
  const gateway = createLinkServer({
    upstreamPort,
    cookieName: 'dsh_link_test',
    authenticate: token => (token === credential ? { id: 'peer' } : undefined),
    redeem: async () => ({ ok: false, status: 400, reason: 'invalid', message: 'Not used by this test.' }),
    nativeCookie: async () => 'native=test',
    nativeCookieRejected: () => undefined,
  })
  const port = await listen(gateway.server)
  const nextDownstream = nextRequest(gateway.server)
  const nextUpstream = nextRequest(native)
  const peer = http.request({
    host: '127.0.0.1',
    port,
    method: 'POST',
    path: '/api/session/list',
    headers: { cookie: `dsh_link_test=${credential}`, 'content-length': 0 },
    agent: false,
  })
  peer.on('error', () => undefined)
  peer.end()
  try {
    const [upstream, downstream] = await Promise.all([nextUpstream, nextDownstream])
    if (phase === 'during the body') {
      const peerResponse = once(peer, 'response')
      upstream.response.writeHead(200, { 'content-length': 1_000_000 })
      upstream.response.write('started')
      await peerResponse
    }
    const nativeClosed = once(upstream.request.socket, 'close', { signal: AbortSignal.timeout(1000) })
    const downstreamClosed = once(downstream.response, 'close')
    peer.destroy()
    await downstreamClosed
    await expect(nativeClosed).resolves.toEqual([false])
  } finally {
    peer.destroy()
    gateway.closeAll()
    await Promise.all([close(gateway.server), close(native)])
  }
})
