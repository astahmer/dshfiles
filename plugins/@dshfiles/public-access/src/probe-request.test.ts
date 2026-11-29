import { createSocket } from 'node:dgram'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, expect, it } from 'vitest'
import { ProbeRequest } from './probe-request.js'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

/** A one-record DNS server: every A question is answered with 127.0.0.1. */
const fakeDns = async (): Promise<string> => {
  const socket = createSocket('udp4')
  socket.on('message', (query, remote) => {
    // Header: same id, response + recursion available, 1 question, 1 answer.
    const header = Buffer.from([query[0] ?? 0, query[1] ?? 0, 0x81, 0x80, 0, 1, 0, 1, 0, 0, 0, 0])
    const question = query.subarray(12)
    const answer = Buffer.from([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 127, 0, 0, 1])
    socket.send(Buffer.concat([header, question, answer]), remote.port, remote.address)
  })
  await new Promise<void>(resolve => socket.bind(0, '127.0.0.1', resolve))
  cleanups.push(() => socket.close())
  return `127.0.0.1:${String(socket.address().port)}`
}

const httpServer = async (): Promise<number> => {
  const server = createServer((_request, response) => response.end('nonce-123'))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => server.close())
  // SAFETY: a TCP server listening on a port reports an AddressInfo.
  return (server.address() as AddressInfo).port
}

it('retries a name this machine cannot resolve through public resolvers, as for a fresh quick-tunnel hostname', async () => {
  const port = await httpServer()
  const dns = await fakeDns()
  const url = `http://fresh-tunnel-name.invalid:${String(port)}/.well-known/dsh-public-access`
  await expect(ProbeRequest.get(url, AbortSignal.timeout(5_000), [])).rejects.toSatisfy(ProbeRequest.isNameNotFound)
  await expect(ProbeRequest.get(url, AbortSignal.timeout(5_000), [dns])).resolves.toEqual({ status: 200, body: 'nonce-123' })
})

it('does not retry a failure that is not a missing name', async () => {
  const dns = await fakeDns()
  await expect(ProbeRequest.get('http://127.0.0.1:1/x', AbortSignal.timeout(5_000), [dns])).rejects.toMatchObject({ code: 'ECONNREFUSED' })
})
