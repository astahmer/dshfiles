import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { defineApi, method, PluginApiError } from '@dshfiles/dshx/api'
import { Schema } from 'effect'
import { createHostApiClient, defineHost } from '@dshfiles/dshx/host'
import { createTestHost } from '@dshfiles/dshx/testing'
import { recordSpans } from '@dshfiles/dshx/tracing'
import { sessionsApi } from '@dshfiles/session-controller/sessions-api'
import { ThreadPlacement } from '@dshfiles/session-controller/thread-placement'
import { afterEach, expect, it } from 'vitest'
import { clientSetups } from './client-setup.js'
import { mcpEndpointApi } from './endpoint-api.js'
import endpointHost from './host.js'
import { isLocalAddress } from './local-address.js'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const unused = () => Promise.reject(new Error('not used by this test'))

/** The sessions owner stands in for session-controller: it records what the MCP tools asked for. */
const fixture = async (options: { readonly isolationUnavailable?: boolean } = {}) => {
  const root = await mkdtemp(join(tmpdir(), 'mcp-endpoint-'))
  const host = await createTestHost()
  cleanups.push(async () => {
    await host.dispose()
    await rm(root, { recursive: true, force: true })
  })
  const ctx = host.ctx
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: join(root, 'storage') })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  ctx.provide('workspaceRegistry', { list: () => [{ id: 'project-1', title: 'sample', path: '/tmp/sample', sessionIds: new Set<string>() }] })
  const routes: WebRoute[] = []
  ctx.provide('webServer', {
    port: 3080,
    host: '127.0.0.1',
    protocol: 'http:',
    getOrigin: () => 'http://127.0.0.1:3080',
    register: (route: WebRoute) => {
      routes.push(route)
      return () => routes.splice(routes.indexOf(route), 1)
    },
  })
  const created: unknown[] = []
  await host.mount(
    defineHost({
      name: '@dshfiles/session-controller',
      apis: [
        sessionsApi.host({
          list: () => ({ threads: [{ sessionId: 'session-1', title: 'Fix login', running: false, updatedAt: 1 }], total: 1, truncated: false }),
          messages: ({ input }) => ({ sessionId: input.sessionId, running: false, entries: [{ seq: 3, role: 'assistant', text: 'Done.' }], truncated: false }),
          create: ({ input }) => {
            if (options.isolationUnavailable && input.placement?.kind === 'isolated')
              throw new PluginApiError('No available workspace provider; retry with a provider.', { code: 'placement-provider-unavailable' })
            created.push(input)
            return { sessionId: 'session-2' }
          },
          prompt: () => ({ accepted: true as const }),
          wait: () => ({ status: 'idle' as const }),
          interrupt: () => ({ interrupted: true as const }),
          command: unused,
          message: unused,
          compact: unused,
          selectModel: unused,
          selectAgent: unused,
          instructions: unused,
          setInstruction: unused,
          generate: unused,
        }),
      ],
    }),
    { packageId: '@dshfiles/session-controller' },
  )
  const writes: string[] = []
  const pluginApi = defineApi({
    owner: '@test/plugin',
    id: 'sample',
    version: 1,
    methods: {
      read: method({ description: 'Read sample.', input: Schema.Struct({}), output: Schema.String, tool: { name: 'sample_read', readOnly: true } }),
      write: method({
        description: 'Write sample.',
        input: Schema.Struct({ confirm: Schema.Literal(true) }),
        output: Schema.String,
        tool: { name: 'sample_write', readOnly: false },
      }),
    },
  })
  await host.mount(
    defineHost({
      apis: [
        pluginApi.host({
          read: () => 'sample output',
          write: () => {
            writes.push('write')
            return 'written'
          },
        }),
      ],
    }),
    { packageId: '@test/plugin' },
  )
  await host.mount(endpointHost, { packageId: '@dshfiles/mcp-endpoint' })
  const route = routes.find(candidate => candidate.path === '/mcp')
  if (route === undefined) throw new Error('the Host registered no /mcp route')
  const server: Server = createServer((request, response) => void route.handler(request, response))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise(resolve => server.close(() => resolve())))
  // SAFETY: a TCP server listening on a port reports an AddressInfo, never a pipe path.
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`
  return { ctx, url, created, writes, endpoint: createHostApiClient(ctx, mcpEndpointApi, '@acme/settings') }
}

const connect = async (input: { readonly url: string; readonly token: string }) => {
  const client = new Client({ name: 'test-client', version: '1.0.0' })
  const transport = new StreamableHTTPClientTransport(new URL(input.url), { requestInit: { headers: { authorization: `Bearer ${input.token}` } } })
  await client.connect(transport)
  cleanups.push(() => client.close())
  return client
}

const post = (input: { readonly url: string; readonly headers?: Record<string, string> }) =>
  fetch(input.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...input.headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  })

it('refuses every client until a token is issued, then only the bearer of the current token', async () => {
  const { url, endpoint } = await fixture()
  const before = await post({ url })
  expect(before.status).toBe(401)
  expect(before.headers.get('www-authenticate')).toBe('Bearer realm="dsh"')
  expect(await before.text()).toContain('No MCP token has been issued yet')

  const { token, status } = await endpoint.rotateToken({})
  expect(token).toMatch(/^dshmcp_[\w-]{43}$/)
  expect(status).toMatchObject({
    path: '/mcp',
    localUrl: 'http://127.0.0.1:3080/mcp',
    lanUrl: null,
    lanEnabled: false,
    token: { createdAt: expect.any(Number) },
  })
  expect(JSON.stringify(await endpoint.status({}))).not.toContain(token)

  expect((await post({ url, headers: { authorization: 'Bearer dshmcp_wrong' } })).status).toBe(401)
  expect((await post({ url, headers: { authorization: `Bearer ${token}`, origin: 'https://evil.example' } })).status).toBe(403)
  expect((await post({ url, headers: { authorization: `Bearer ${token}` } })).status).toBe(200)
  const streamRequest = await fetch(url, { headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' } })
  expect([streamRequest.status, streamRequest.headers.get('allow')]).toEqual([405, 'POST'])

  const rotated = await endpoint.rotateToken({})
  expect((await post({ url, headers: { authorization: `Bearer ${token}` } })).status).toBe(401)
  await endpoint.revokeToken({ confirm: true })
  expect((await post({ url, headers: { authorization: `Bearer ${rotated.token}` } })).status).toBe(401)
})

it('drives threads through MCP tools backed by the sessions API, one span per request', async () => {
  const { url, endpoint, created } = await fixture()
  const { token } = await endpoint.rotateToken({})
  const client = await connect({ url, token })
  const tools = await client.listTools()
  expect(tools.tools.map(tool => tool.name).toSorted()).toEqual([
    'create_thread',
    'list_projects',
    'list_threads',
    'read_thread',
    'send_message',
    'stop_turn',
    'wait_for_turn',
  ])
  const listThreads = tools.tools.find(tool => tool.name === 'list_threads')
  expect(listThreads?.inputSchema).toMatchObject({
    type: 'object',
    properties: { query: { type: 'string', maxLength: 200 }, limit: { type: 'integer', minimum: 1, maximum: 200 } },
  })
  expect(tools.tools.find(tool => tool.name === 'create_thread')?.inputSchema).toMatchObject({
    properties: { placement: Schema.toJsonSchemaDocument(Schema.optional(ThreadPlacement.intent)).schema },
  })
  const readThread = tools.tools.find(tool => tool.name === 'read_thread')
  expect(readThread?.inputSchema.required).toEqual(['sessionId'])

  const recorder = recordSpans()
  try {
    const listed = await client.callTool({ name: 'list_threads', arguments: { limit: 5 } })
    expect(JSON.stringify(listed.content)).toContain('Fix login')
    const span = recorder.span('mcp request')
    expect(span.attributes).toMatchObject({ 'dshx.mcp.outcome': 'accepted', 'mcp.method.name': 'tools/call', 'gen_ai.tool.name': 'list_threads' })
    expect(recorder.span('list_threads')).toBeDefined()
  } finally {
    recorder.stop()
  }

  const result = await client.callTool({ name: 'create_thread', arguments: { cwd: '/tmp/project', prompt: 'Say hi', model: { provider: 'p', model: 'm' } } })
  expect(JSON.stringify(result.content)).toContain('session-2')
  expect(created).toEqual([{ cwd: '/tmp/project', prompt: 'Say hi', model: { provider: 'p', model: 'm' } }])
  await client.callTool({ name: 'create_thread', arguments: { projectId: 'project-1', placement: { kind: 'isolated', base: 'exact/base' } } })
  expect(created[1]).toEqual({ projectId: 'project-1', placement: { kind: 'isolated', base: 'exact/base' } })
  const read = await client.callTool({ name: 'read_thread', arguments: { sessionId: 'session-2' } })
  expect(JSON.stringify(read.content)).toContain('Done.')
  const waited = await client.callTool({ name: 'wait_for_turn', arguments: { sessionId: 'session-2', timeoutMs: 1_000 } })
  expect(JSON.stringify(waited.content)).toContain('idle')

  const refused = await client.callTool({ name: 'send_message', arguments: { sessionId: 'session-2', text: 'x', mode: 'nope' } })
  expect(refused.isError).toBe(true)
})

it('returns isolated-placement refusals through actual MCP dispatch without creating a thread', async () => {
  const { url, endpoint, created } = await fixture({ isolationUnavailable: true })
  const { token } = await endpoint.rotateToken({})
  const client = await connect({ url, token })
  const result = await client.callTool({ name: 'create_thread', arguments: { projectId: 'project-1', placement: { kind: 'isolated', base: 'main' } } })
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result.content)).toContain('placement-provider-unavailable')
  expect(created).toEqual([])
  const invalid = await client.callTool({ name: 'create_thread', arguments: { cwd: '/plain', placement: { kind: 'isolated' } } })
  expect(invalid.isError).toBe(true)
  expect(created).toEqual([])
})

it('gates plugin tools by the current mode and validates writes', async () => {
  const { url, endpoint, writes } = await fixture()
  const { token } = await endpoint.rotateToken({})
  const client = await connect({ url, token })
  expect((await endpoint.status({})).pluginTools).toBe('off')
  expect((await client.listTools()).tools.some(tool => tool.name === 'sample_read')).toBe(false)
  expect((await client.callTool({ name: 'sample_read', arguments: {} })).isError).toBe(true)
  expect((await endpoint.setPluginTools({ mode: 'read-only' })).pluginTools).toBe('read-only')
  const readOnly = (await client.listTools()).tools
  expect(readOnly.find(tool => tool.name === 'sample_read')?.annotations?.readOnlyHint).toBe(true)
  expect(readOnly.some(tool => tool.name === 'sample_write' || tool.name.startsWith('mcp_endpoint_'))).toBe(false)
  expect((await client.callTool({ name: 'sample_write', arguments: { confirm: true } })).isError).toBe(true)
  expect(writes).toEqual([])
  const recorder = recordSpans()
  try {
    expect(JSON.stringify((await client.callTool({ name: 'sample_read', arguments: {} })).content)).toContain('sample output')
    expect(recorder.span('mcp request').attributes).toMatchObject({ 'gen_ai.tool.name': 'sample_read' })
    expect(recorder.span('sample/read').attributes).toMatchObject({ 'dshx.api.caller': 'plugin', 'dshx.api.caller.package': '@dshfiles/mcp-endpoint' })
    expect(recorder.span('sample/read').parentSpanId).toBe(recorder.span('mcp request').spanId)
  } finally {
    recorder.stop()
  }
  expect((await endpoint.setPluginTools({ mode: 'read-write' })).pluginTools).toBe('read-write')
  const write = (await client.listTools()).tools.find(tool => tool.name === 'sample_write')
  expect(write?.annotations?.readOnlyHint).toBe(false)
  expect((await client.callTool({ name: 'sample_write', arguments: {} })).isError).toBe(true)
  expect(writes).toEqual([])
  expect(JSON.stringify((await client.callTool({ name: 'sample_write', arguments: { confirm: true } })).content)).toContain('written')
  expect(writes).toEqual(['write'])
  expect((await endpoint.setPluginTools({ mode: 'off' })).pluginTools).toBe('off')
  expect((await client.callTool({ name: 'sample_write', arguments: { confirm: true } })).isError).toBe(true)
})

it('keeps LAN access off until the user turns it on', async () => {
  const { endpoint } = await fixture()
  expect((await endpoint.status({})).lanEnabled).toBe(false)
  expect((await endpoint.setLanAccess({ enabled: true })).lanEnabled).toBe(true)
  expect((await endpoint.setLanAccess({ enabled: false })).lanEnabled).toBe(false)
})

it('treats only loopback and this machine’s own addresses as local', () => {
  expect(isLocalAddress('127.0.0.1')).toBe(true)
  expect(isLocalAddress('::ffff:127.0.0.1')).toBe(true)
  expect(isLocalAddress('::1')).toBe(true)
  expect(isLocalAddress('203.0.113.9')).toBe(false)
  expect(isLocalAddress(undefined)).toBe(false)
})

it('builds client setup instructions with and without an issued token', () => {
  const url = 'http://127.0.0.1:3080/mcp'
  const token = 'dshmcp_example'
  const without = clientSetups({ url, token: undefined })
  const withToken = clientSetups({ url, token })
  expect(without.map(client => client.id)).toEqual(['claude', 'codex', 'cursor', 'vscode', 'json'])
  expect(JSON.stringify(without)).not.toContain(token)
  expect(without.every(client => !('installUrl' in client))).toBe(true)
  expect(without[0]?.snippet).toContain('Bearer $DSH_MCP_TOKEN')
  expect(without[1]?.snippet).toBe(`codex mcp add dsh --url ${url} --bearer-token-env-var DSH_MCP_TOKEN`)
  expect(without[2]?.snippet).toContain('${env:DSH_MCP_TOKEN}')
  expect(without[3]?.snippet).toContain('${env:DSH_MCP_TOKEN}')
  expect(without[4]?.snippet).toContain('${env:DSH_MCP_TOKEN}')
  expect(withToken[0]?.snippet).toContain(`Bearer ${token}`)
  expect(withToken[1]?.snippet).toBe(`export DSH_MCP_TOKEN=${token}\n${without[1]?.snippet}`)
  expect(withToken[3]?.snippet).toContain(`Bearer ${token}`)
  expect(withToken[4]?.snippet).toContain(`Bearer ${token}`)
  const cursor = withToken[2]
  expect(cursor?.snippet).toContain(`Bearer ${token}`)
  const link = cursor && 'installUrl' in cursor ? cursor.installUrl : undefined
  expect(link).toBeDefined()
  const encoded = new URL(link ?? '').searchParams.get('config')
  const config = Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Struct({ url: Schema.String, headers: Schema.Struct({ Authorization: Schema.String }) })),
  )(atob(encoded ?? ''))
  expect(config).toEqual({ url, headers: { Authorization: `Bearer ${token}` } })
})
