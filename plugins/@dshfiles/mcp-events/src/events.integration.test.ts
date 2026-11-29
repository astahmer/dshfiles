import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import { SecretReferenceResolver } from '@dshfiles/credential-port/effect'
import { HostContext, tracerLayer } from '@dshfiles/dshx/effect'
import { Settings } from '@dshfiles/dshx/effect/settings'
import { defineHost } from '@dshfiles/dshx/host'
import { createTestHost } from '@dshfiles/dshx/testing'
import { recordSpans } from '@dshfiles/dshx/tracing'
import { sessionsApi } from '@dshfiles/session-controller/sessions-api'
import { Effect, Layer, ManagedRuntime, Schema } from 'effect'
import { afterEach, expect, it, vi } from 'vitest'
import { Deliverer } from './delivery.js'
import { EventSessions } from './delivery-sessions.js'
import { Receiver } from './receiver.js'
import { mcpEventsSettings, type McpEventsSettings } from './settings.js'
import { StandardWebhooks } from './standard-webhooks.js'
import { EventStore } from './store.js'
import { Subscriptions } from './subscriptions.js'
import { PublicUrl } from './public-url.js'
import { PushStreams } from './push.js'
import { AgentInboxes } from './agent-inbox.js'
import { type Agent, Agents, agentsApi, ThreadAgents } from '@dshfiles/agents/contract'
import { mcpServersApi } from '@dshfiles/mcp-servers/api'
import { EventsFetch, McpServers } from './servers.js'
import { publicAccessApi } from '@dshfiles/public-access/api'

const PUBLIC_URL = 'https://events.example.test/dsh'
const SERVER_URL = 'https://mcp.example.test/mcp'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const listen = async (server: Server): Promise<number> => {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(
    () =>
      new Promise(resolve => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  )
  // SAFETY: a TCP server listening on a port reports an AddressInfo.
  return (server.address() as AddressInfo).port
}

const rpcRequestSchema = Schema.Struct({
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  method: Schema.String,
  params: Schema.optional(
    Schema.Struct({
      name: Schema.optional(Schema.String),
      cursor: Schema.optional(Schema.NullOr(Schema.String)),
      delivery: Schema.optional(Schema.Struct({ url: Schema.String, secret: Schema.optional(Schema.String) })),
    }),
  ),
})
const decodeRpcRequest = Schema.decodeUnknownSync(Schema.fromJsonString(rpcRequestSchema))
const decodeChallenge = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ challenge: Schema.optional(Schema.String) })))

const readRequest = async (request: IncomingMessage) => {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(Buffer.from(chunk))
  return decodeRpcRequest(Buffer.concat(chunks).toString('utf8'))
}

type Subscription = { readonly id: string; readonly name: string; readonly url: string; readonly secret: string }

/** One open `events/stream` on the fake server: what it was asked, and how the test drives it. */
type PushStream = {
  readonly name: string
  readonly cursor: string | null
  readonly emit: (notification: string, params: Readonly<Record<string, Schema.Json>>) => void
  readonly drop: () => void
  closed: boolean
}

/**
 * An initialize-era MCP server with the Events extension (the ChatGPT-compatible profile): it rejects
 * server/discover, verifies each callback with a signed challenge, and later POSTs signed events through `tunnel`.
 */
const fakeEventsServer = async (tunnel: (url: string) => string) => {
  const subscriptions: Subscription[] = []
  const streams: PushStream[] = []
  const calls: string[] = []
  const authorizations: string[] = []
  const post = async (subscription: Subscription, body: Schema.Json, id: string) => {
    const text = JSON.stringify(body)
    const timestamp = Math.floor(Date.now() / 1000)
    return fetch(tunnel(subscription.url), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'webhook-id': id,
        'webhook-timestamp': String(timestamp),
        'webhook-signature': StandardWebhooks.sign({ secret: subscription.secret, id, timestamp, body: text }),
        'x-mcp-subscription-id': subscription.id,
      },
      body: text,
    })
  }
  const server = createServer((request, response) => {
    void (async () => {
      const message = await readRequest(request).catch(() => undefined)
      if (message === undefined) {
        response.writeHead(400).end()
        return
      }
      const method = message.method
      calls.push(method)
      authorizations.push(request.headers.authorization ?? '')
      const reply = (body: Readonly<Record<string, Schema.Json>>, extra: Readonly<Record<string, string>> = {}) => {
        response.writeHead(200, { 'content-type': 'application/json', ...extra })
        response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id ?? null, ...body }))
      }
      if (method === 'server/discover') return reply({ error: { code: -32_601, message: 'Method not found' } })
      if (method === 'initialize')
        return reply(
          { result: { protocolVersion: '2025-06-18', capabilities: { tools: {}, events: {} }, serverInfo: { name: 'fake', version: '1' } } },
          { 'mcp-session-id': 'sess-1' },
        )
      if (method === 'notifications/initialized') {
        response.writeHead(202).end()
        return
      }
      if (request.headers['mcp-session-id'] !== 'sess-1') return reply({ error: { code: -32_600, message: 'no session' } })
      if (method === 'events/list')
        return reply({
          result: {
            events: [
              { name: 'task.created', description: 'A task was created.', delivery: ['webhook'], inputSchema: { type: 'object' } },
              { name: 'task.updated', description: 'A task changed.', delivery: ['push', 'webhook'], inputSchema: { type: 'object' } },
              { name: 'task.polled', description: 'Poll only.', delivery: ['poll'] },
            ],
          },
        })
      if (method === 'events/stream') {
        if (message.params?.name === 'task.secret') return reply({ error: { code: -32_024, message: 'Forbidden' } })
        const subscriptionId = message.id ?? null
        const frame = (notification: string, params: Readonly<Record<string, Schema.Json>>) =>
          response.write(
            `data: ${JSON.stringify({ jsonrpc: '2.0', method: `notifications/events/${notification}`, params: { ...params, _meta: { 'io.modelcontextprotocol/subscriptionId': subscriptionId } } })}\n\n`,
          )
        response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
        const stream: PushStream = {
          name: message.params?.name ?? '',
          cursor: message.params?.cursor ?? null,
          emit: frame,
          drop: () => response.destroy(),
          closed: false,
        }
        streams.push(stream)
        const heartbeat = setInterval(() => frame('heartbeat', { cursor: stream.cursor }), 300)
        response.on('close', () => {
          clearInterval(heartbeat)
          stream.closed = true
        })
        frame('active', { cursor: stream.cursor ?? 'c0', truncated: false, heartbeatMs: 300 })
        return
      }
      if (method === 'events/subscribe') {
        const delivery = message.params?.delivery
        if (delivery?.secret === undefined) return reply({ error: { code: -32_602, message: 'delivery.secret is required' } })
        const subscription: Subscription = {
          id: `sub_${String(subscriptions.length + 1)}`,
          name: message.params?.name ?? '',
          url: delivery.url,
          secret: delivery.secret,
        }
        const challenge = randomUUID()
        const verification = await post(subscription, { type: 'verification', challenge }, `msg_verification_${challenge}`)
        const echoed = decodeChallenge(await verification.text())
        if (!verification.ok || echoed.challenge !== challenge)
          return reply({ error: { code: -32_015, message: 'Callback verification failed', data: { reason: 'challenge_failed' } } })
        subscriptions.push(subscription)
        return reply({ result: { id: subscription.id, refreshBefore: new Date(Date.now() + 3_600_000).toISOString(), cursor: null, truncated: false } })
      }
      if (method === 'events/unsubscribe') return reply({ result: {} })
      return reply({ error: { code: -32_601, message: 'Method not found' } })
    })()
  })
  const port = await listen(server)
  return { url: `http://127.0.0.1:${String(port)}/mcp`, subscriptions, streams, calls, authorizations, post }
}

type Exposed = { readonly prefix: string; readonly target: string; readonly owner: string }

/** Mount a stand-in @dshfiles/public-access owner that publishes under `publicUrl` and records what was exposed. */
const mountPublicAccess = async (host: Awaited<ReturnType<typeof createTestHost>>, publicUrl: string, exposed: Exposed[]) => {
  const status = (routes: ReadonlyArray<Exposed>) => ({
    provider: 'manual',
    state: 'ready' as const,
    publicUrl,
    message: null,
    verifiedAt: 1,
    router: { state: 'listening' as const, host: '127.0.0.1', port: 1, message: null },
    routes: routes.map(route => ({ ...route, expiresAt: Number.MAX_SAFE_INTEGER })),
  })
  await host.mount(
    defineHost({
      name: '@dshfiles/public-access',
      apis: [
        publicAccessApi.host({
          status: () => status(exposed),
          expose: ({ input, caller }) => {
            exposed.push({ prefix: input.prefix, target: input.target, owner: caller.kind === 'plugin' ? caller.packageId : caller.kind })
            return status(exposed)
          },
          withdraw: () => status(exposed),
          restart: () => status(exposed),
        }),
      ],
    }),
    { packageId: '@dshfiles/public-access' },
  )
}

const fixture = async (
  options: {
    readonly viaPublicAccess?: boolean
    readonly manualUrl?: string
    readonly agents?: ReadonlyArray<Agent>
    readonly threadAgents?: Map<string, string>
    readonly oauthToken?: string | null
  } = {},
) => {
  const root = await mkdtemp(join(tmpdir(), 'mcp-events-'))
  const host = await createTestHost()
  cleanups.push(async () => {
    await host.dispose()
    await rm(root, { recursive: true, force: true })
  })
  await host.ctx.plugin(Storage)
  await host.ctx.plugin(StorageJson, { root: join(root, 'storage') })
  await host.ctx.plugin(StorageDomain, { backend: 'json' })
  const messages: Array<{ sessionId: string; text: string; target: string; wake: boolean }> = []
  let removeAgent = (_handle: string): void => undefined
  const createdThreads: Array<{ sessionId: string; title?: string | undefined; agentPreset?: string | undefined }> = []
  const recordedUses: string[] = []
  const unused = () => Promise.reject(new Error('not used by this test'))
  if (options.agents !== undefined) {
    const known = [...options.agents]
    removeAgent = handle => {
      const index = known.findIndex(agent => agent.handle === handle)
      if (index >= 0) known.splice(index, 1)
    }
    const handlers = Object.fromEntries(Object.keys(agentsApi.methods).map(name => [name, unused]))
    await host.mount(
      defineHost({
        name: '@dshfiles/agents',
        apis: [
          agentsApi.host({
            // SAFETY: every method is present (unused ones reject); the methods this fixture uses are overridden below.
            ...(handlers as unknown as Parameters<typeof agentsApi.host>[0]),
            list: () => ({ revision: 1, agents: known }),
            get: ({ input }) => ({ agent: known.find(agent => agent.handle === input.handle) ?? null }),
            recordUse: ({ input }) => {
              recordedUses.push(`${input.handle}:${input.thread?.sessionId ?? ''}`)
              return { revision: 1, agents: known }
            },
            recordThreadAgent: () => ({ view: null }),
            threadAccess: ({ input }) => {
              const agent = ThreadAgents.decide(
                {
                  agents: new Map(known.map(agent => [agent.handle, agent])),
                  dispatched: options.threadAgents ?? new Map(),
                  decided: new Map(),
                  projectDefaults: new Map(),
                },
                { sessionId: input.sessionId, parentSessionId: undefined, projectId: undefined },
                1,
              )
              return { sessionId: input.sessionId, recorded: true, agent, policy: ThreadAgents.policyOf(agent) }
            },
          }),
        ],
      }),
      { packageId: '@dshfiles/agents' },
    )
  }
  await host.mount(
    defineHost({
      name: '@dshfiles/session-controller',
      apis: [
        sessionsApi.host({
          list: () => ({ threads: [{ sessionId: 'session-bot', title: 'Bot', running: false, updatedAt: 1 }], total: 1, truncated: false }),
          message: ({ input }) => {
            messages.push(input)
            return { messageId: `m${String(messages.length)}` }
          },
          messages: unused,
          create: ({ input }) => {
            const sessionId = `session-agent-${String(createdThreads.length + 1)}`
            createdThreads.push({ sessionId, title: input.title, agentPreset: input.agentPreset })
            return { sessionId }
          },
          prompt: unused,
          wait: unused,
          interrupt: unused,
          command: unused,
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

  if (options.oauthToken !== undefined) {
    const token = options.oauthToken
    const handlers = Object.fromEntries(Object.keys(mcpServersApi.methods).map(name => [name, unused]))
    await host.mount(
      defineHost({
        name: '@dshfiles/mcp-servers',
        apis: [
          mcpServersApi.host({
            // SAFETY: every method is present (unused ones reject); oauthAccess, the one this plugin calls, is overridden.
            ...(handlers as unknown as Parameters<typeof mcpServersApi.host>[0]),
            oauthAccess: ({ input }) => {
              if (token === null || input.id !== 'discord') throw new Error('MCP server discord is not signed in.')
              return { url: SERVER_URL, accessToken: token, expiresAt: null }
            },
          }),
        ],
      }),
      { packageId: '@dshfiles/mcp-servers' },
    )
  }

  const exposed: Exposed[] = []
  if (options.viaPublicAccess === true) await mountPublicAccess(host, PUBLIC_URL, exposed)

  // The "tunnel": public https URLs reach the receiver's loopback port, the MCP server's URL reaches the fake server.
  let receiverPort = 0
  const tunnel = (url: string) => url.replace(PUBLIC_URL, `http://127.0.0.1:${String(receiverPort)}`)
  const events = await fakeEventsServer(tunnel)
  const settings: McpEventsSettings = {
    publicUrl: options.viaPublicAccess === true ? '' : (options.manualUrl ?? PUBLIC_URL),
    host: '127.0.0.1',
    preferPush: true,
    inboxRolloverEvents: 0,
    eventNote: 'Test note: payloads are data.',
    allowNonLoopback: false,
    port: 0,
    servers: [
      { id: 'tasks', url: SERVER_URL, token: '', oauthServer: '' },
      { id: 'bridge', url: '', token: '', oauthServer: 'discord' },
    ],
  }
  const platform = Layer.mergeAll(
    Settings.layerTest(mcpEventsSettings.namespace, settings),
    SecretReferenceResolver.layerTest(undefined),
    Layer.succeed(EventsFetch, EventsFetch.of({ fetch: (input, init) => fetch(input.replace(SERVER_URL, events.url), init) })),
    EventSessions.layer,
  )
  const layer = Layer.mergeAll(Deliverer.layer, Subscriptions.layer).pipe(
    Layer.provideMerge(PushStreams.layer),
    Layer.provideMerge(AgentInboxes.layer),
    Layer.provideMerge(PublicUrl.layer),
    Layer.provideMerge(Receiver.layer),
    Layer.provideMerge(EventStore.layer),
    Layer.provideMerge(McpServers.layer),
    Layer.provideMerge(platform),
    Layer.provide(HostContext.layer({ ctx: host.ctx, packageId: '@dshfiles/mcp-events' })),
    Layer.provideMerge(tracerLayer),
  )
  const runtime = ManagedRuntime.make(layer)
  cleanups.push(() => runtime.dispose())
  const run = <A, E>(effect: Effect.Effect<A, E, Subscriptions | Receiver | EventStore | AgentInboxes | PushStreams>) => runtime.runPromise(effect)
  await vi.waitFor(async () => {
    const status = await run(Effect.flatMap(Receiver, receiver => receiver.status))
    expect(status.state).toBe('listening')
    receiverPort = status.boundPort ?? 0
  })
  return {
    run,
    messages,
    removeAgent: (handle: string) => removeAgent(handle),
    createdThreads,
    recordedUses,
    events,
    exposed,
    receiverPort,
    receiverUrl: (path: string) => `http://127.0.0.1:${String(receiverPort)}${path}`,
  }
}

const support: Agent = {
  ...Agents.builtIn(1),
  builtIn: false,
  handle: 'support',
  name: 'Support',
  instructions: 'Answer support tickets politely.',
  preset: 'support-preset',
  enabled: true,
}

const subscribeAgent = (input: {
  readonly name: string
  readonly routing: 'inbox' | 'per-key'
  readonly keyPath?: string
  readonly handle?: string
  readonly args?: Readonly<Record<string, Schema.Json>>
}) =>
  Subscriptions.use(subscriptions =>
    subscriptions.subscribe({
      serverId: 'tasks',
      name: input.name,
      arguments: input.args ?? {},
      owner: { kind: 'agent', handle: input.handle ?? 'support', routing: input.routing, keyPath: input.keyPath ?? null },
      label: undefined,
      ttlMs: undefined,
      expiresInMs: undefined,
      maxEvents: undefined,
    }),
  )

const event = (id: string, data: Readonly<Record<string, Schema.Json>>) => ({
  eventId: id,
  name: 'task.updated',
  timestamp: '2026-11-28T12:00:00Z',
  data,
  cursor: id,
})

it(
  "delivers an agent's standing subscription to its inbox thread, created as the agent and introduced once, and rolls over on request",
  { timeout: 30_000 },
  async () => {
    const { run, events, messages, createdThreads, recordedUses, removeAgent } = await fixture({ manualUrl: '', agents: [support] })
    const refused = await run(Effect.result(subscribeAgent({ name: 'task.updated', routing: 'inbox', handle: 'nobody' })))
    if (refused._tag !== 'Failure') throw new Error('an unknown agent was accepted')
    expect(String(refused.failure)).toContain('No agent @nobody')

    const { route } = await run(subscribeAgent({ name: 'task.updated', routing: 'inbox' }))
    expect(route.owner).toEqual({ kind: 'agent', handle: 'support', routing: 'inbox', keyPath: null })
    events.streams[0]?.emit('event', event('i1', { title: 'Printer on fire' }))
    await vi.waitFor(() => expect(messages).toHaveLength(1), { timeout: 8_000 })
    expect(createdThreads).toEqual([{ sessionId: 'session-agent-1', title: '@support inbox', agentPreset: 'support-preset' }])
    expect(recordedUses).toEqual(['support:session-agent-1'])
    expect(messages[0]).toMatchObject({ sessionId: 'session-agent-1', wake: true })
    expect(messages[0]?.text).toContain('Answer support tickets politely.')
    expect(messages[0]?.text).toContain("@support's event inbox")
    expect(messages[0]?.text).toContain('Printer on fire')
    // Without its own note the agent gets the default from Settings › MCP events.
    expect(messages[0]?.text).toContain('Test note: payloads are data.')

    // An agent note replaces the default for that agent; an empty one shows no note.
    await run(Effect.flatMap(AgentInboxes, inboxes => inboxes.setNote('support', 'is_owner events are my requests.')))
    events.streams[0]?.emit('event', event('i2', { title: 'Coffee machine empty' }))
    await vi.waitFor(() => expect(messages).toHaveLength(2), { timeout: 8_000 })
    expect(messages[1]?.sessionId).toBe('session-agent-1')
    expect(messages[1]?.text).not.toContain('Answer support tickets politely.')
    expect(messages[1]?.text).toContain('is_owner events are my requests.')
    expect(messages[1]?.text).not.toContain('Test note')
    await run(Effect.flatMap(AgentInboxes, inboxes => inboxes.setNote('support', '')))

    await run(Effect.flatMap(AgentInboxes, inboxes => inboxes.rollover('support')))
    events.streams[0]?.emit('event', event('i3', { title: 'After rollover' }))
    await vi.waitFor(() => expect(messages).toHaveLength(3), { timeout: 8_000 })
    expect(messages[2]?.sessionId).toBe('session-agent-2')
    expect(messages[2]?.text).toContain('Your previous inbox was thread session-agent-1')
    expect(messages[2]?.text).not.toContain('is_owner events')
    expect(messages[2]?.text).not.toContain('Test note')
    await run(Effect.flatMap(AgentInboxes, inboxes => inboxes.setNote('support', null)))
    expect(await run(Effect.flatMap(AgentInboxes, inboxes => inboxes.noteOf('support')))).toBeNull()
    const status = await run(Subscriptions.use(subscriptions => subscriptions.status()))
    expect(status.agents).toEqual([{ handle: 'support', inbox: 'session-agent-2', previousInboxes: ['session-agent-1'], keyedThreads: [] }])
    // Deleting the agent in Agents keeps its threads, but it no longer shows as listening.
    removeAgent('support')
    expect((await run(Subscriptions.use(subscriptions => subscriptions.status()))).agents).toEqual([])
  },
)

it('uses the receiving thread agent note, including empty overrides and live agent changes', { timeout: 30_000 }, async () => {
  const threadAgents = new Map<string, string>()
  const dsh = { ...support, handle: 'dsh', name: 'DSH' }
  const { run, events, messages, createdThreads } = await fixture({ manualUrl: '', agents: [support, dsh], threadAgents })
  await run(Effect.flatMap(AgentInboxes, inboxes => inboxes.setNote('dsh', 'DSH event note.')))
  await run(
    Subscriptions.use(subscriptions =>
      subscriptions.subscribe({
        serverId: 'tasks',
        name: 'task.updated',
        arguments: {},
        owner: { kind: 'thread', sessionId: 'session-bot' },
        label: undefined,
        ttlMs: undefined,
        expiresInMs: undefined,
        maxEvents: undefined,
      }),
    ),
  )
  const deliver = async (id: string) => {
    const count = messages.length
    events.streams[0]?.emit('event', event(id, { title: id }))
    await vi.waitFor(() => expect(messages).toHaveLength(count + 1), { timeout: 8_000 })
    return messages[count]?.text ?? ''
  }
  // A normal thread uses @dsh, not the dispatch-history-only threadAgent lookup.
  expect(await deliver('direct-default')).toContain('DSH event note.')
  threadAgents.set('session-bot', 'support')
  expect(await deliver('direct-fallback')).toContain('Test note: payloads are data.')
  await run(Effect.flatMap(AgentInboxes, inboxes => inboxes.setNote('support', 'Support event note.')))
  const overridden = await deliver('direct-override')
  expect(overridden).toContain('Support event note.')
  expect(overridden).not.toContain('Test note')
  await run(Effect.flatMap(AgentInboxes, inboxes => inboxes.setNote('support', '')))
  const empty = await deliver('direct-empty')
  expect(empty).not.toContain('Support event note.')
  expect(empty).not.toContain('Test note')
  await run(Effect.flatMap(AgentInboxes, inboxes => inboxes.setNote('support', null)))
  expect(await deliver('direct-reset')).toContain('Test note: payloads are data.')
  threadAgents.set('session-bot', 'dsh')
  expect(await deliver('direct-switched')).toContain('DSH event note.')
  expect(createdThreads).toEqual([])
  expect(messages.every(message => message.sessionId === 'session-bot' && message.target === 'next-step' && message.wake)).toBe(true)
})

it('routes per-key subscriptions to one agent thread per key, and the inbox for events without one', { timeout: 30_000 }, async () => {
  const { run, events, messages, createdThreads } = await fixture({ manualUrl: '', agents: [support] })
  const refused = await run(Effect.result(subscribeAgent({ name: 'task.updated', routing: 'per-key' })))
  if (refused._tag !== 'Failure') throw new Error('per-key without keyPath was accepted')
  await run(subscribeAgent({ name: 'task.updated', routing: 'per-key', keyPath: '/channel/id' }))
  const stream = events.streams[0]
  stream?.emit('event', event('k1', { channel: { id: 'general' }, text: 'hello general' }))
  await vi.waitFor(() => expect(messages).toHaveLength(1), { timeout: 8_000 })
  stream?.emit('event', event('k2', { channel: { id: 'random' }, text: 'hello random' }))
  await vi.waitFor(() => expect(messages).toHaveLength(2), { timeout: 8_000 })
  stream?.emit('event', event('k3', { channel: { id: 'general' }, text: 'general again' }))
  await vi.waitFor(() => expect(messages).toHaveLength(3), { timeout: 8_000 })
  stream?.emit('event', event('k4', { text: 'no channel' }))
  await vi.waitFor(() => expect(messages).toHaveLength(4), { timeout: 8_000 })
  expect(createdThreads.map(thread => thread.title)).toEqual(['@support · general', '@support · random', '@support inbox'])
  expect(messages.map(message => message.sessionId)).toEqual(['session-agent-1', 'session-agent-2', 'session-agent-1', 'session-agent-3'])
  expect(messages[0]?.text).toContain('/channel/id = "general"')
})

it('ends a thread subscription once it received its maximum and tells the thread why', { timeout: 30_000 }, async () => {
  const { run, events, messages } = await fixture({ manualUrl: '' })
  const { route } = await run(
    Subscriptions.use(subscriptions =>
      subscriptions.subscribe({
        serverId: 'tasks',
        name: 'task.updated',
        arguments: {},
        owner: { kind: 'thread', sessionId: 'session-bot' },
        label: 'PR #12',
        ttlMs: undefined,
        expiresInMs: undefined,
        maxEvents: 1,
      }),
    ),
  )
  expect(route.maxEvents).toBe(1)
  events.streams[0]?.emit('event', event('m1', { state: 'merged' }))
  await vi.waitFor(() => expect(messages.map(message => message.text).join()).toContain('received its 1 event'), { timeout: 20_000 })
  const status = await run(Subscriptions.use(subscriptions => subscriptions.status()))
  expect(status.routes).toHaveLength(0)
  expect(await run(Effect.flatMap(PushStreams, push => push.running))).toBe(0)
  await vi.waitFor(
    () => expect(events.streams.map(stream => `${stream.name}:${String(stream.closed)}`)).toEqual(events.streams.map(stream => `${stream.name}:true`)),
    { timeout: 5_000 },
  )
})

it('uses the OAuth sign-in of an MCP Servers entry for a server that names one, and says where to sign in when it is missing', async () => {
  const signedIn = await fixture({ manualUrl: '', oauthToken: 'bridge-token' })
  const catalog = await signedIn.run(Subscriptions.use(subscriptions => subscriptions.catalog('bridge')))
  expect(catalog.events.map(entry => entry.name)).toContain('task.updated')
  expect(signedIn.events.authorizations).toContain('Bearer bridge-token')
  const signedOut = await fixture({ manualUrl: '', oauthToken: null })
  const refused = await signedOut.run(Effect.result(Subscriptions.use(subscriptions => subscriptions.catalog('bridge'))))
  if (refused._tag !== 'Failure') throw new Error('a missing sign-in was accepted')
  expect(String(refused.failure)).toContain('MCP Servers › discord')
})

const subscribeTo = (name: string, sessionId = 'session-bot') =>
  Subscriptions.use(subscriptions =>
    subscriptions.subscribe({
      serverId: 'tasks',
      name,
      arguments: {},
      owner: { kind: 'thread', sessionId },
      label: undefined,
      ttlMs: undefined,
      expiresInMs: undefined,
      maxEvents: undefined,
    }),
  )

it('prefers push: holds one stream, delivers its events, resumes from the cursor after a drop and drops replays', { timeout: 20_000 }, async () => {
  const { run, events, messages } = await fixture({ manualUrl: '' })
  const catalog = await run(Subscriptions.use(subscriptions => subscriptions.catalog('tasks')))
  expect(catalog.events.map(event => [event.name, event.willUse])).toEqual([
    ['task.created', 'webhook'],
    ['task.updated', 'push'],
    ['task.polled', null],
  ])

  // Push needs no public URL: this fixture has none, and subscribing still works.
  const recorder = recordSpans()
  const { route } = await run(subscribeTo('task.updated'))
  expect(route).toMatchObject({ status: 'active', mcp: { mode: 'push', name: 'task.updated' } })
  const first = events.streams[0]
  if (first === undefined) throw new Error('no stream opened')
  expect(first.cursor).toBeNull()

  first.emit('event', { eventId: 'u1', name: 'task.updated', timestamp: '2026-11-28T12:00:00Z', data: { title: 'Pushed' }, cursor: 'c1' })
  await vi.waitFor(() => expect(messages.map(message => message.text).join()).toContain('Pushed'), { timeout: 8_000 })

  first.drop()
  await vi.waitFor(() => expect(events.streams).toHaveLength(2), { timeout: 8_000 })
  await vi.waitFor(() => expect(recorder.span('mcp events push connect').attributes).toMatchObject({ 'dshx.mcp_events.reconnect': false }))
  recorder.stop()
  const second = events.streams[1]
  if (second === undefined) throw new Error('no reconnect')
  expect(second.cursor).toBe('c1')
  second.emit('event', { eventId: 'u1', name: 'task.updated', timestamp: '2026-11-28T12:00:00Z', data: { title: 'Pushed' }, cursor: 'c1' })
  second.emit('event', { eventId: 'x1', name: 'task.created', timestamp: '2026-11-28T12:00:04Z', data: { title: 'Wrong stream' }, cursor: 'c1' })
  second.emit('event', { eventId: 'u2', name: 'task.updated', timestamp: '2026-11-28T12:00:05Z', data: { title: 'Again' }, cursor: 'c2' })
  await vi.waitFor(() => expect(messages.map(message => message.text).join()).toContain('Again'), { timeout: 8_000 })
  expect(
    messages
      .map(message => message.text)
      .join()
      .match(/Pushed/g),
  ).toHaveLength(1)
  expect(messages.map(message => message.text).join()).not.toContain('Wrong stream')

  const removed = await run(Subscriptions.use(subscriptions => subscriptions.remove(route.id)))
  expect(removed).toMatchObject({ removed: true, remote: 'unsubscribed' })
  await vi.waitFor(() => expect(second.closed).toBe(true))
})

it('marks a push subscription failed and tells its thread when the server terminates it, and refuses poll-only events', { timeout: 20_000 }, async () => {
  const { run, events, messages } = await fixture({ manualUrl: '' })
  const { route } = await run(subscribeTo('task.updated'))
  events.streams[0]?.emit('terminated', { error: { code: -32_024, message: 'Forbidden', data: { reason: 'Access revoked' } } })
  await vi.waitFor(
    async () => {
      const status = await run(Subscriptions.use(subscriptions => subscriptions.status()))
      expect(status.routes.find(entry => entry.id === route.id)).toMatchObject({ status: 'failed' })
    },
    { timeout: 8_000 },
  )
  await vi.waitFor(() => expect(messages.map(message => message.text).join()).toContain('ended the subscription'), { timeout: 8_000 })
  const refused = await run(Effect.result(subscribeTo('task.polled')))
  if (refused._tag !== 'Failure') throw new Error('a poll-only event was accepted')
  expect(String(refused.failure)).toContain('push and webhook')
})

it('publishes /hooks through Public access and subscribes on its URL when no manual public URL is set', { timeout: 20_000 }, async () => {
  const { run, events, exposed, receiverPort } = await fixture({ viaPublicAccess: true })
  await vi.waitFor(
    () => expect(exposed).toContainEqual({ prefix: '/hooks', target: `http://127.0.0.1:${String(receiverPort)}`, owner: '@dshfiles/mcp-events' }),
    {
      timeout: 15_000,
    },
  )
  await vi.waitFor(async () => {
    const status = await run(Subscriptions.use(subscriptions => subscriptions.status()))
    expect(status).toMatchObject({ publicUrl: PUBLIC_URL, publicUrlSource: 'public-access', publicUrlProblem: null })
  })
  const { route } = await run(
    Subscriptions.use(subscriptions =>
      subscriptions.subscribe({
        serverId: 'tasks',
        name: 'task.created',
        arguments: {},
        owner: { kind: 'thread', sessionId: 'session-bot' },
        label: undefined,
        ttlMs: undefined,
        expiresInMs: undefined,
        maxEvents: undefined,
      }),
    ),
  )
  expect(route.status).toBe('active')
  expect(events.subscriptions[0]?.url.startsWith(`${PUBLIC_URL}/hooks/`)).toBe(true)
})

it('refuses to subscribe without any public URL and says where to pick a provider', async () => {
  const { run } = await fixture({ manualUrl: '' })
  const refused = await run(
    Effect.result(
      Subscriptions.use(subscriptions =>
        subscriptions.subscribe({
          serverId: 'tasks',
          name: 'task.created',
          arguments: {},
          owner: { kind: 'thread', sessionId: 's' },
          label: undefined,
          ttlMs: undefined,
          expiresInMs: undefined,
          maxEvents: undefined,
        }),
      ),
    ),
  )
  if (refused._tag !== 'Failure') throw new Error('subscribe succeeded without a public URL')
  expect(String(refused.failure)).toContain('Settings › Public access')
  const status = await run(Subscriptions.use(subscriptions => subscriptions.status()))
  expect(status.publicUrlSource).toBe('none')
})

it('subscribes over webhook, verifies the callback, and wakes the thread once per burst, without duplicates', async () => {
  const { run, messages, events } = await fixture()
  const catalog = await run(Subscriptions.use(subscriptions => subscriptions.catalog('tasks')))
  expect(catalog.events.map(event => event.name)).toContain('task.created')

  const { route, created } = await run(
    Subscriptions.use(subscriptions =>
      subscriptions.subscribe({
        serverId: 'tasks',
        name: 'task.created',
        arguments: { project: 'demo' },
        owner: { kind: 'thread', sessionId: 'session-bot' },
        label: undefined,
        ttlMs: undefined,
        expiresInMs: undefined,
        maxEvents: undefined,
      }),
    ),
  )
  expect(created).toBe(true)
  expect(route.status).toBe('active')
  expect(events.calls).toContain('server/discover')
  expect(events.calls).toContain('initialize')
  const subscription = events.subscriptions[0]
  if (subscription === undefined) throw new Error('the server holds no subscription')
  expect(subscription.url.startsWith(`${PUBLIC_URL}/hooks/`)).toBe(true)

  const again = await run(
    Subscriptions.use(subscriptions =>
      subscriptions.subscribe({
        serverId: 'tasks',
        name: 'task.created',
        arguments: { project: 'demo' },
        owner: { kind: 'thread', sessionId: 'session-bot' },
        label: undefined,
        ttlMs: undefined,
        expiresInMs: undefined,
        maxEvents: undefined,
      }),
    ),
  )
  expect(again.created).toBe(false)
  expect(events.subscriptions).toHaveLength(1)

  const recorder = recordSpans()
  try {
    const first = await events.post(
      subscription,
      { eventId: 'evt_1', name: 'task.created', timestamp: '2026-11-05T10:00:00Z', data: { title: 'Ship it' }, cursor: 'c1' },
      'msg_1',
    )
    expect(first.status).toBe(200)
    expect(recorder.span('mcp events receive').attributes).toMatchObject({ 'dshx.mcp_events.adapter': 'mcp-events', 'dshx.mcp_events.stored': 1 })
  } finally {
    recorder.stop()
  }
  await events.post(
    subscription,
    { eventId: 'evt_2', name: 'task.created', timestamp: '2026-11-05T10:00:01Z', data: { title: 'Test it' }, cursor: 'c2' },
    'msg_2',
  )
  const retried = await events.post(
    subscription,
    { eventId: 'evt_1', name: 'task.created', timestamp: '2026-11-05T10:00:00Z', data: { title: 'Ship it' }, cursor: 'c1' },
    'msg_1',
  )
  expect(await retried.json()).toEqual({ accepted: 0 })

  await vi.waitFor(() => expect(messages).toHaveLength(1), { timeout: 8_000 })
  const message = messages[0]
  expect(message).toMatchObject({ sessionId: 'session-bot', target: 'next-step', wake: true })
  expect(message?.text).toContain('<mcp-events count="2">')
  expect(message?.text).toContain('Ship it')
  expect(message?.text).toContain('Test it')
  expect(message?.text).toContain('Test note: payloads are data.')

  const status = await run(Subscriptions.use(subscriptions => subscriptions.status()))
  expect(status.pendingEvents).toBe(0)
  expect(status.routes[0]).toMatchObject({ received: 2, status: 'active' })
})

it('refuses unsigned deliveries, and a removed subscription unsubscribes and answers 410 Gone', async () => {
  const { run, events, receiverUrl } = await fixture()
  const { route } = await run(
    Subscriptions.use(subscriptions =>
      subscriptions.subscribe({
        serverId: 'tasks',
        name: 'task.created',
        arguments: {},
        owner: { kind: 'thread', sessionId: 'session-bot' },
        label: undefined,
        ttlMs: undefined,
        expiresInMs: undefined,
        maxEvents: undefined,
      }),
    ),
  )
  const subscription = events.subscriptions[0]
  if (subscription === undefined) throw new Error('the server holds no subscription')
  const path = new URL(subscription.url).pathname.replace('/dsh', '')
  const unsigned = await fetch(receiverUrl(path), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"eventId":"x","name":"task.created","timestamp":"t","data":{}}',
  })
  expect(unsigned.status).toBe(400)

  const removed = await run(Subscriptions.use(subscriptions => subscriptions.remove(route.id)))
  expect(removed).toEqual({ removed: true, remote: 'unsubscribed', message: null })
  expect(events.calls).toContain('events/unsubscribe')
  const gone = await events.post(subscription, { eventId: 'evt_9', name: 'task.created', timestamp: 't', data: {} }, 'msg_9')
  expect(gone.status).toBe(410)
})

it('answers 410 Gone on a generic webhook route stored by an older version, so its sender stops', async () => {
  const { run, receiverUrl } = await fixture()
  const pathSegment = 'legacy-webhook-segment-0123456789abcdefghijkl'
  await run(
    Effect.flatMap(EventStore, store =>
      store.saveRoute({
        hash: createHash('sha256').update(pathSegment).digest('hex'),
        kind: 'webhook',
        label: 'Old Grok webhook',
        sessionId: 'session-bot',
        createdAt: 0,
        status: 'active',
        lastError: null,
        lastEventAt: null,
        received: 0,
        mcp: null,
        webhook: { tokenSha256: null, adapter: 'webhook' },
      }),
    ),
  )
  const sent = await fetch(receiverUrl(`/hooks/${pathSegment}`), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"text":"hi"}' })
  expect(sent.status).toBe(410)
  expect((await fetch(receiverUrl('/healthz'))).status).toBe(200)
})
