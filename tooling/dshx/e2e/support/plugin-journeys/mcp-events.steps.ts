import { execFileSync } from 'node:child_process'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { expect, type Page } from '@playwright/test'
import * as Schema from 'effect/Schema'
import { Agents, agentsApi } from '../../../../../plugins/@dshfiles/agents/src/contract.js'
import { mcpEventsApi } from '../../../../../plugins/@dshfiles/mcp-events/src/events-api.js'
import { publicAccessApi } from '../../../../../plugins/@dshfiles/public-access/src/api.js'
import { sessionsApi } from '../../../../../plugins/@dshfiles/session-controller/src/sessions-api.js'
import { connectDshxApiClient } from '../../../packages/dshx/src/platform/dshx-api-client.js'
import { DSHFILES_ROOT } from '../../../packages/dshx/src/project/local-bundles.js'
import { After, Then, When } from '../bdd.js'
import { finishJourneyAssertions, openSettingsDialog, profileFor, recordAssertion, settingsPage } from '../steps.js'

/** A loopback MCP Events server (initialize era) whose one event type is delivered by push only. */
type FakePushServer = { readonly url: string; readonly server: Server; readonly streams: ServerResponse[] }

const servers = new WeakMap<Page, FakePushServer>()
const subscribedThreads = new WeakMap<Page, string>()

const requestSchema = Schema.fromJsonString(Schema.Struct({ id: Schema.optional(Schema.Union([Schema.String, Schema.Number])), method: Schema.String }))

const startFakePushServer = async (): Promise<FakePushServer> => {
  const streams: ServerResponse[] = []
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const message = Schema.decodeUnknownSync(requestSchema)(Buffer.concat(chunks).toString('utf8'))
      const reply = (body: Readonly<Record<string, Schema.Json>>, headers: Readonly<Record<string, string>> = {}) => {
        response.writeHead(200, { 'content-type': 'application/json', ...headers })
        response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id ?? null, ...body }))
      }
      if (message.method === 'server/discover') return reply({ error: { code: -32601, message: 'Method not found' } })
      if (message.method === 'initialize')
        return reply(
          { result: { protocolVersion: '2025-06-18', capabilities: { events: {} }, serverInfo: { name: 'journey', version: '1' } } },
          { 'mcp-session-id': 'journey' },
        )
      if (message.method === 'notifications/initialized') return void response.writeHead(202).end()
      if (message.method === 'events/list')
        return reply({ result: { events: [{ name: 'ticket.opened', description: 'A support ticket was opened.', delivery: ['push'] }] } })
      if (message.method === 'events/stream') {
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.write(`data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/events/active', params: { cursor: 'c0', heartbeatMs: 1000 } })}\n\n`)
        const beat = setInterval(
          () => response.write(`data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/events/heartbeat', params: { cursor: 'c0' } })}\n\n`),
          1000,
        )
        response.on('close', () => clearInterval(beat))
        streams.push(response)
        return
      }
      return reply({ error: { code: -32601, message: 'Method not found' } })
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  // SAFETY: a TCP server listening on a port reports an AddressInfo.
  return { url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/mcp`, server, streams }
}

After(async ({ page }: { page: Page }) => {
  const fake = servers.get(page)
  if (fake === undefined) return
  fake.server.closeAllConnections()
  await new Promise<void>(resolve => fake.server.close(() => resolve()))
})

/** Write one setting through `dshx config set`, as a user script would. */
const configSet = (page: Page, namespace: string, path: string, value: Schema.Json) =>
  execFileSync(
    process.execPath,
    [join(DSHFILES_ROOT, 'tooling/dshx/packages/dshx/dist/cli/bin.js'), 'config', 'set', namespace, path, JSON.stringify(value), '--url', profileFor(page).url],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )

When('a local MCP Events server with a push event is configured in MCP events settings', async ({ page }: { page: Page }) => {
  const fake = await startFakePushServer()
  servers.set(page, fake)
  configSet(page, 'dshfiles-mcp-events', 'servers', [{ id: 'tickets', url: fake.url, token: '', oauthServer: '' }])
})

When('a new thread subscribes to that push event', async ({ page }: { page: Page }) => {
  const url = profileFor(page).url
  const sessions = await connectDshxApiClient(sessionsApi, { url })
  const { sessionId } = await sessions.create({ title: 'Ticket watcher' })
  subscribedThreads.set(page, sessionId)
  const events = await connectDshxApiClient(mcpEventsApi, { url })
  const subscribed = await events.subscribe({ serverId: 'tickets', name: 'ticket.opened', sessionId })
  await recordAssertion(page, 'mcp-events-push-subscribed', () => {
    expect(subscribed.route).toMatchObject({ status: 'active', mcp: { mode: 'push', name: 'ticket.opened' } })
  })
})

Then('Settings › MCP events lists the push subscription for that thread', async ({ page }: { page: Page }) => {
  await openSettingsDialog(page)
  const dialog = settingsPage(page)
  await dialog.getByRole('button', { name: 'MCP events', exact: true }).click()
  const routes = dialog.getByRole('region', { name: 'Event routes' })
  await recordAssertion(page, 'mcp-events-settings-lists-push-route', async () => {
    await expect(routes.getByText('tickets · ticket.opened', { exact: false })).toBeVisible()
    await expect(routes.getByText('active', { exact: true })).toBeVisible()
  })
  await finishJourneyAssertions(page)
})

When('the MCP server pushes a ticket event', async ({ page }: { page: Page }) => {
  const stream = servers.get(page)?.streams.at(-1)
  if (stream === undefined) throw new Error('The thread never opened a push stream.')
  stream.write(
    `data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/events/event', params: { eventId: 't-1', name: 'ticket.opened', timestamp: new Date().toISOString(), data: { subject: 'Printer on fire' }, cursor: 'c1' } })}\n\n`,
  )
})

Then('the event reaches that thread as a message', async ({ page }: { page: Page }) => {
  const url = profileFor(page).url
  const sessionId = subscribedThreads.get(page)
  if (sessionId === undefined) throw new Error('No thread subscribed in this scenario.')
  const sessions = await connectDshxApiClient(sessionsApi, { url })
  await recordAssertion(page, 'mcp-events-push-delivered', async () => {
    await expect
      .poll(async () => (await sessions.messages({ sessionId, limit: 20 })).entries.map(entry => entry.text).join('\n'), { timeout: 20_000 })
      .toContain('Printer on fire')
  })
  await finishJourneyAssertions(page)
})

Then('Public access publishes only the MCP events hooks route', async ({ page }: { page: Page }) => {
  const access = await connectDshxApiClient(publicAccessApi, { url: profileFor(page).url })
  await expect.poll(async () => (await access.status({})).routes.map(route => route.prefix), { timeout: 20_000 }).toContain('/hooks')
  const status = await access.status({})
  const router = `http://127.0.0.1:${String(status.router.port)}`
  await recordAssertion(page, 'public-access-router-serves-only-routes', async () => {
    expect((await fetch(`${router}/`)).status).toBe(404)
    expect((await fetch(`${router}/api/sessions`)).status).toBe(404)
    expect((await fetch(`${router}/.well-known/dsh-public-access`)).status).toBe(200)
  })
  await openSettingsDialog(page)
  const dialog = settingsPage(page)
  await dialog.getByRole('button', { name: 'Public access', exact: true }).click()
  await recordAssertion(page, 'public-access-settings-show-published-route', async () => {
    await expect(dialog.getByRole('region', { name: 'Public access status' }).getByText('Published: /hooks', { exact: false })).toBeVisible()
  })
  await finishJourneyAssertions(page)
})

const AGENT_INSTRUCTIONS = 'Triage support tickets and answer politely.'

When('an agent @support exists', async ({ page }: { page: Page }) => {
  const agents = await connectDshxApiClient(agentsApi, { url: profileFor(page).url })
  const draft = {
    ...Agents.builtIn(1),
    handle: 'support',
    name: 'Support',
    glyph: '',
    description: 'Answers tickets',
    instructions: AGENT_INSTRUCTIONS,
    enabled: true,
  }
  const { builtIn: _builtIn, createdAt: _createdAt, updatedAt: _updatedAt, lastUsedAt: _lastUsedAt, threadCount: _threadCount, ...agent } = draft
  await agents.save({ agent })
})

When('@support subscribes its inbox to that push event', async ({ page }: { page: Page }) => {
  const events = await connectDshxApiClient(mcpEventsApi, { url: profileFor(page).url })
  const subscribed = await events.subscribe({ serverId: 'tickets', name: 'ticket.opened', agent: 'support' })
  await recordAssertion(page, 'mcp-events-agent-subscribed', () => {
    expect(subscribed.route).toMatchObject({ status: 'active', owner: { kind: 'agent', handle: 'support', routing: 'inbox' } })
  })
})

Then("the event opens @support's inbox thread with the agent's instructions", async ({ page }: { page: Page }) => {
  const url = profileFor(page).url
  const events = await connectDshxApiClient(mcpEventsApi, { url })
  const sessions = await connectDshxApiClient(sessionsApi, { url })
  await recordAssertion(page, 'mcp-events-agent-inbox-delivered', async () => {
    await expect.poll(async () => (await events.status({})).agents.find(agent => agent.handle === 'support')?.inbox ?? null, { timeout: 20_000 }).not.toBeNull()
    const inbox = (await events.status({})).agents.find(agent => agent.handle === 'support')?.inbox
    if (inbox === null || inbox === undefined) throw new Error('No inbox thread was created.')
    await expect
      .poll(async () => (await sessions.messages({ sessionId: inbox, limit: 20 })).entries.map(entry => entry.text).join('\n'), { timeout: 20_000 })
      .toContain('Printer on fire')
    const text = (await sessions.messages({ sessionId: inbox, limit: 20 })).entries.map(entry => entry.text).join('\n')
    expect(text).toContain(AGENT_INSTRUCTIONS)
  })
  await finishJourneyAssertions(page)
})
