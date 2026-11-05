import { defineApi, method } from '@dshfiles/dshx/api'
import * as Schema from 'effect/Schema'

const ONLY_WHEN_ASKED = 'Call only when the user asked for this.'

const sessionId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))
const routeId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{16}$/, { message: 'Use the 16-character route id from mcp_events_status.' }))
const label = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(120))

export const listenStatusSchema = Schema.Struct({
  state: Schema.Literals(['starting', 'listening', 'port-in-use', 'failed']),
  host: Schema.String,
  configuredPort: Schema.Number,
  boundPort: Schema.NullOr(Schema.Number),
  message: Schema.NullOr(Schema.String),
})
export type ListenStatus = typeof listenStatusSchema.Type

export const ownerViewSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('thread'), sessionId: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal('agent'),
    handle: Schema.String,
    routing: Schema.Literals(['inbox', 'per-key']),
    keyPath: Schema.NullOr(Schema.String),
  }),
])

export const routeViewSchema = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(['mcp-events', 'webhook']),
  label: Schema.String,
  sessionId: Schema.String,
  /** Who receives the events: one thread, or an agent's inbox / per-key threads. */
  owner: ownerViewSchema,
  expiresAt: Schema.NullOr(Schema.Number),
  maxEvents: Schema.NullOr(Schema.Number),
  status: Schema.Literals(['pending', 'active', 'failed']),
  lastError: Schema.NullOr(Schema.String),
  received: Schema.Number,
  lastEventAt: Schema.NullOr(Schema.Number),
  createdAt: Schema.Number,
  mcp: Schema.NullOr(
    Schema.Struct({
      serverId: Schema.String,
      name: Schema.String,
      arguments: Schema.Record(Schema.String, Schema.Json),
      /** push: a held stream, no public URL; webhook: signed POSTs to the public URL. */
      mode: Schema.Literals(['push', 'webhook']),
      refreshBefore: Schema.NullOr(Schema.String),
      /** False when the callback URL is not the current public URL: the next refresh moves it. */
      onCurrentPublicUrl: Schema.Boolean,
    }),
  ),
  webhook: Schema.NullOr(Schema.Struct({ adapter: Schema.String, requiresToken: Schema.Boolean })),
})
export type RouteView = typeof routeViewSchema.Type

export const statusSchema = Schema.Struct({
  publicUrl: Schema.String,
  /** Why new subscriptions and webhooks cannot be created yet, with what to do; null when the public URL is usable. */
  publicUrlProblem: Schema.NullOr(Schema.String),
  /** manual (Settings › MCP events › Public URL), public-access (Settings › Public access), or none. */
  publicUrlSource: Schema.Literals(['manual', 'public-access', 'none']),
  /** A warning about the public URL even when it is usable, e.g. that Public access could not verify it yet. */
  publicUrlNote: Schema.NullOr(Schema.String),
  listen: listenStatusSchema,
  servers: Schema.Array(Schema.Struct({ id: Schema.String, url: Schema.String, hasToken: Schema.Boolean })),
  routes: Schema.Array(routeViewSchema),
  /** Each agent with standing subscriptions: its current inbox, older inboxes and per-key threads. */
  agents: Schema.Array(
    Schema.Struct({
      handle: Schema.String,
      inbox: Schema.NullOr(Schema.String),
      previousInboxes: Schema.Array(Schema.String),
      keyedThreads: Schema.Array(Schema.Struct({ key: Schema.String, sessionId: Schema.String })),
    }),
  ),
  pendingEvents: Schema.Number,
})
export type EventsStatus = typeof statusSchema.Type

export const catalogEntrySchema = Schema.Struct({
  name: Schema.String,
  description: Schema.NullOr(Schema.String),
  webhook: Schema.Boolean,
  push: Schema.Boolean,
  /** The delivery mode a new subscription would use; null when DSH cannot receive this event. */
  willUse: Schema.NullOr(Schema.Literals(['push', 'webhook'])),
  inputSchema: Schema.NullOr(Schema.Record(Schema.String, Schema.Json)),
  payloadSchema: Schema.NullOr(Schema.Record(Schema.String, Schema.Json)),
})

const threadOptionSchema = Schema.Struct({ sessionId: Schema.String, title: Schema.String, running: Schema.Boolean })

const renderRoutes = (status: EventsStatus): string => {
  const lines = [
    status.publicUrlProblem === null
      ? `Public URL (${status.publicUrlSource}): ${status.publicUrl}${status.publicUrlNote === null ? '' : ` — ${status.publicUrlNote}`}`
      : `Public URL not usable: ${status.publicUrlProblem}`,
    `Receiver: ${status.listen.state}${status.listen.boundPort === null ? '' : ` on ${status.listen.host}:${String(status.listen.boundPort)}`}${status.listen.message === null ? '' : ` (${status.listen.message})`}`,
    `Servers: ${status.servers.length === 0 ? 'none configured' : status.servers.map(server => server.id).join(', ')}`,
    `Pending events: ${String(status.pendingEvents)}`,
  ]
  for (const route of status.routes) {
    const what = route.mcp === null ? `webhook (${route.webhook?.adapter ?? 'webhook'})` : `${route.mcp.serverId} ${route.mcp.name} [${route.mcp.mode}]`
    const to =
      route.owner.kind === 'thread'
        ? `thread ${route.owner.sessionId}`
        : `@${route.owner.handle} ${route.owner.routing === 'inbox' ? 'inbox' : `one thread per ${route.owner.keyPath ?? 'key'}`}`
    const until = [
      route.expiresAt === null ? null : `until ${new Date(route.expiresAt).toISOString()}`,
      route.maxEvents === null ? null : `max ${String(route.maxEvents)} events`,
    ]
      .filter(part => part !== null)
      .join(', ')
    lines.push(
      `- ${route.id} ${route.status} ${what} "${route.label}" → ${to}, ${String(route.received)} received${until === '' ? '' : ` (${until})`}${route.lastError === null ? '' : `, last error: ${route.lastError}`}`,
    )
  }
  for (const agent of status.agents)
    lines.push(
      `Agent @${agent.handle}: inbox ${agent.inbox ?? 'not created yet'}${agent.keyedThreads.length === 0 ? '' : `, ${String(agent.keyedThreads.length)} per-key thread(s)`}`,
    )
  return lines.join('\n')
}

/**
 * Event inbox for long-running threads: MCP Events subscriptions (push or webhook), each bound to one thread. Webhooks
 * from arbitrary senders belong to @dshfiles/project-automations.
 */
export const mcpEventsApi = defineApi({
  id: 'mcp-events',
  version: 1,
  owner: '@dshfiles/mcp-events',
  methods: {
    status: method({
      description:
        'The event receiver: public URL and whether it is usable, the local listener, configured MCP Events servers, every subscription and webhook with the thread it wakes, and events not yet delivered. Never returns secrets. Read-only.',
      input: Schema.Record(Schema.String, Schema.Never),
      output: statusSchema,
      readOnly: true,
      tool: { name: 'mcp_events_status', readOnly: true, render: renderRoutes },
    }),
    catalog: method({
      description: 'The events one configured MCP Events server offers (events/list), with their subscription arguments and payload schemas. Read-only.',
      input: Schema.Struct({ serverId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)) }),
      output: Schema.Struct({ serverId: Schema.String, events: Schema.Array(catalogEntrySchema) }),
      readOnly: true,
      tool: {
        name: 'mcp_events_catalog',
        readOnly: true,
        render: output =>
          output.events.length === 0
            ? `${output.serverId} offers no events.`
            : output.events
                .map(event => `- ${event.name} (${event.willUse === null ? 'cannot be received' : `by ${event.willUse}`}): ${event.description ?? ''}`)
                .join('\n'),
      },
    }),
    subscribe: method({
      description: `Subscribe to one event of a configured MCP Events server, by push (a held stream, preferred) or by webhook through the public URL, whichever the server offers. Without agent, the calling thread (or sessionId) receives the events: use expiresInMs or maxEvents to stop once the matter is settled. With agent, it becomes a standing subscription of that agent: events go to its inbox thread, or with routing "per-key" to one thread per value of keyPath in the event data (e.g. "/channelId" for one thread per chat channel); those threads are created as the agent. Subscribing again with the same server, event, arguments and receiver returns the existing subscription. Call only when the user asked to watch something.`,
      input: Schema.Struct({
        serverId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
        name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
        arguments: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
        sessionId: Schema.optional(sessionId),
        agent: Schema.optional(
          Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,39}$/, { message: 'Use an agent handle without @, e.g. "support".' })),
        ),
        routing: Schema.optional(Schema.Literals(['inbox', 'per-key'])),
        keyPath: Schema.optional(Schema.String.check(Schema.isPattern(/^\/[^\s]{1,200}$/, { message: 'Use a JSON Pointer such as "/channelId".' }))),
        expiresInMs: Schema.optional(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(60_000))),
        maxEvents: Schema.optional(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1))),
        label: Schema.optional(label),
        ttlMs: Schema.optional(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(60_000))),
      }),
      output: Schema.Struct({ route: routeViewSchema, created: Schema.Boolean }),
      tool: {
        name: 'mcp_events_subscribe',
        render: output =>
          `${output.created ? 'Subscribed' : 'Already subscribed'}: ${output.route.mcp?.name ?? ''} on ${output.route.mcp?.serverId ?? ''} by ${output.route.mcp?.mode ?? 'webhook'} → ${output.route.owner.kind === 'thread' ? `thread ${output.route.owner.sessionId}` : `@${output.route.owner.handle} (${output.route.owner.routing})`} (route ${output.route.id}).`,
      },
    }),
    remove: method({
      description: `Stop one subscription or webhook by route id: an MCP subscription is unsubscribed on its server, and its URL stops accepting events. Events already received are still delivered. ${ONLY_WHEN_ASKED}`,
      input: Schema.Struct({ routeId, confirm: Schema.Literal(true) }),
      output: Schema.Struct({
        removed: Schema.Boolean,
        remote: Schema.Literals(['unsubscribed', 'not-applicable', 'failed']),
        message: Schema.NullOr(Schema.String),
      }),
      tool: {
        name: 'mcp_events_remove',
        render: output =>
          output.removed
            ? `Removed.${output.remote === 'failed' ? ` The server did not confirm the unsubscribe (${output.message ?? 'unknown error'}); it will get 410 Gone and stop.` : ''}`
            : 'No route with that id.',
      },
    }),
    agentNote: method({
      description: "An agent's own event note (the text before each event message), or null when it uses the default from Settings › MCP events. Read-only.",
      input: Schema.Struct({ agent: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(40)) }),
      output: Schema.Struct({ note: Schema.NullOr(Schema.String), defaultNote: Schema.String }),
      tool: {
        name: 'mcp_events_agent_note',
        readOnly: true,
        render: output => (output.note === null ? `Uses the default note: ${output.defaultNote || '(none)'}` : `Own note: ${output.note || '(none)'}`),
      },
    }),
    setAgentNote: method({
      description: `Set the text shown before each event message for one agent: a string (empty for no note), or null to use the default from Settings › MCP events. ${ONLY_WHEN_ASKED}`,
      input: Schema.Struct({
        agent: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(40)),
        note: Schema.NullOr(Schema.String.check(Schema.isMaxLength(4000))),
      }),
      output: Schema.Struct({ note: Schema.NullOr(Schema.String), defaultNote: Schema.String }),
      tool: { name: 'mcp_events_set_agent_note', render: output => (output.note === null ? 'The agent now uses the default note.' : 'Saved the agent note.') },
    }),
    rollover: method({
      description: `Start a fresh inbox thread for an agent at its next event; the new inbox is told where the old one is. ${ONLY_WHEN_ASKED}`,
      input: Schema.Struct({ agent: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(40)), confirm: Schema.Literal(true) }),
      output: Schema.Struct({ previousInbox: Schema.NullOr(Schema.String) }),
      tool: {
        name: 'mcp_events_inbox_rollover',
        render: output =>
          output.previousInbox === null
            ? 'The agent had no inbox yet; its first event will create one.'
            : `The next event starts a fresh inbox; the previous one was ${output.previousInbox}.`,
      },
    }),
    agentChoices: method({
      description: 'The agents a standing subscription can belong to (handle, name, whether it is on). Read-only.',
      input: Schema.Record(Schema.String, Schema.Never),
      output: Schema.Struct({ agents: Schema.Array(Schema.Struct({ handle: Schema.String, name: Schema.String, enabled: Schema.Boolean })) }),
      readOnly: true,
    }),
    threads: method({
      description: 'Recent threads a webhook can wake, newest first. Read-only.',
      input: Schema.Struct({ query: Schema.optional(Schema.Trim.check(Schema.isMaxLength(200))) }),
      output: Schema.Struct({ threads: Schema.Array(threadOptionSchema) }),
      readOnly: true,
    }),
  },
})
