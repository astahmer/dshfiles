import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import { createConnection } from 'node:net'
import { afterEach, expect, test } from 'vitest'
import { createLinkServer, type LinkServerOptions } from '../src/link-server.js'

const credentialCookie = { cookie: `link-test=${'a'.repeat(43)}` }
const servers: Server[] = []

const listen = (server: Server): Promise<number> => {
  servers.push(server)
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address === null || typeof address === 'string') throw new Error('Expected a loopback port')
      resolve(address.port)
    })
  })
}

afterEach(async () => {
  for (const server of servers.splice(0).reverse()) {
    const closed = new Promise<void>(resolve => server.close(() => resolve()))
    server.closeAllConnections()
    await closed
  }
})

const startLink = async (owner: Server, overrides: Partial<Pick<LinkServerOptions, 'authenticate' | 'nativeCookie'>> = {}) => {
  const link = createLinkServer({
    upstreamPort: await listen(owner),
    cookieName: 'link-test',
    authenticate: () => ({ id: 'synthetic-manager' }),
    nativeCookie: async () => 'native=fixture',
    nativeCookieRejected: () => {},
    ...overrides,
  })
  const url = `http://127.0.0.1:${await listen(link.server)}`
  const read = (path: string, signal?: AbortSignal) => fetch(`${url}${path}`, { headers: credentialCookie, ...(signal === undefined ? {} : { signal }) })
  return { ...link, read }
}

const firstFrame = async (response: Response) => {
  expect(response.status).toBe(200)
  const reader = response.body?.getReader()
  if (reader === undefined) throw new Error('Expected a streaming response')
  expect(await reader.read()).toMatchObject({ done: false })
  return reader
}

const streamingOwner = () => {
  let active = 0
  let closed = 0
  const server = createServer((request, response) => {
    if (request.url === '/normal') return response.end('complete')
    // Model the owner feed's limit without importing the feed into the Link transport test.
    if (active >= 32) {
      response.writeHead(503).end()
      return
    }
    active++
    response.once('close', () => {
      active--
      closed++
    })
    response.writeHead(200, { 'content-type': 'application/x-ndjson' })
    response.write('{"type":"snapshot","rows":[]}\n')
  })
  return { server, active: () => active, closed: () => closed }
}

test('releases the native stream on each linked reader abort, without exhausting owner capacity', async () => {
  const owner = streamingOwner()
  const link = await startLink(owner.server)
  for (let i = 0; i < 33; i++) {
    const controller = new AbortController()
    const reader = await firstFrame(await link.read('/input-status', controller.signal))
    controller.abort()
    await reader.cancel().catch(() => {})
    await expect.poll(owner.closed, { interval: 5, timeout: 500 }).toBe(i + 1)
  }
  expect(owner.active()).toBe(0)
  expect(await (await link.read('/normal')).text()).toBe('complete')
})

test('releases both native readers when their pipelined Link socket disconnects', async () => {
  const owner = streamingOwner()
  const link = await startLink(owner.server)
  const address = link.server.address()
  if (address === null || typeof address === 'string') throw new Error('Expected a loopback port')
  const socket = createConnection({ host: '127.0.0.1', port: address.port })
  try {
    await once(socket, 'connect')
    socket.resume()
    const get = `GET /input-status HTTP/1.1\r\nHost: 127.0.0.1:${address.port}\r\nCookie: ${credentialCookie.cookie}\r\n\r\n`
    socket.write(get + get)
    await expect.poll(owner.active, { interval: 5, timeout: 500 }).toBe(2)
    socket.destroy()
    await expect.poll(owner.closed, { interval: 5, timeout: 500 }).toBe(2)
    expect(owner.active()).toBe(0)
    expect(await (await link.read('/normal')).text()).toBe('complete')
  } finally {
    socket.destroy()
  }
})

test('does not open an upstream request after the linked reader closes during cookie mint', async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<string>()
  const downstreamClosed = Promise.withResolvers<void>()
  const upstreamPaths: string[] = []
  const link = await startLink(
    createServer((request, response) => {
      upstreamPaths.push(request.url ?? '')
      response.end('complete')
    }),
    {
      nativeCookie: () => {
        entered.resolve()
        return release.promise
      },
    },
  )
  link.server.on('request', (request, response) => {
    if (request.url === '/aborted') response.once('close', downstreamClosed.resolve)
  })
  const controller = new AbortController()
  const aborted = link.read('/aborted', controller.signal)
  try {
    await entered.promise
    controller.abort()
    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' })
    await downstreamClosed.promise
  } finally {
    release.resolve('native=fixture')
  }
  expect(await (await link.read('/normal')).text()).toBe('complete')
  expect(upstreamPaths).toEqual(['/normal'])
})

test('does not open upstream when the paired credential is revoked during cookie mint', async () => {
  let allowed = true
  let ownerRequests = 0
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<string>()
  const owner = createServer((_request, response) => {
    ownerRequests++
    response.end('complete')
  })
  const link = await startLink(owner, {
    authenticate: () => (allowed ? { id: 'synthetic-manager' } : undefined),
    nativeCookie: () => {
      entered.resolve()
      return release.promise
    },
  })
  const pending = link.read('/normal')
  await entered.promise
  allowed = false
  link.closeUnauthorised()
  release.resolve('native=fixture')
  expect((await pending).status).toBe(401)
  expect(ownerRequests).toBe(0)
})

test('still closes active owner streams when a paired credential is revoked', async () => {
  let allowed = true
  const owner = streamingOwner()
  const link = await startLink(owner.server, { authenticate: () => (allowed ? { id: 'synthetic-manager' } : undefined) })
  const reader = await firstFrame(await link.read('/input-status'))
  allowed = false
  link.closeUnauthorised()
  await expect.poll(owner.closed, { interval: 5, timeout: 500 }).toBe(1)
  // EOF or an intentional stream abort are both terminal for this reader.
  const ended = reader.read().then(
    value => value.done,
    () => true,
  )
  await expect(ended).resolves.toBe(true)
  expect((await link.read('/input-status')).status).toBe(401)
})
