import { SecretReferenceResolver } from '@dshfiles/credential-port/effect'
import { type ApiCaller, PluginApiError } from '@dshfiles/dshx/api'
import { Api, DshxPlugin } from '@dshfiles/dshx/effect'
import { Settings } from '@dshfiles/dshx/effect/settings'
import { Effect, Layer } from 'effect'
import { AgentInboxes } from './agent-inbox.js'
import { Deliverer } from './delivery.js'
import { EventSessions } from './delivery-sessions.js'
import { mcpEventsApi } from './events-api.js'
import { PublicUrl } from './public-url.js'
import { PushStreams } from './push.js'
import { Receiver } from './receiver.js'
import { EventsFetch, McpServers } from './servers.js'
import { mcpEventsSettings, McpEventsSettingsService } from './settings.js'
import { EventStore, type RouteOwner } from './store.js'
import { Subscriptions } from './subscriptions.js'

/** Who receives a new subscription: an agent (its inbox or per-key threads), or a thread (the caller by default). */
const ownerOf = (
  input: {
    readonly sessionId?: string | undefined
    readonly agent?: string | undefined
    readonly routing?: 'inbox' | 'per-key' | undefined
    readonly keyPath?: string | undefined
  },
  caller: ApiCaller,
): Effect.Effect<RouteOwner, PluginApiError> => {
  if (input.agent !== undefined)
    return Effect.succeed({
      kind: 'agent',
      handle: input.agent,
      routing: input.routing ?? (input.keyPath === undefined ? 'inbox' : 'per-key'),
      keyPath: input.keyPath ?? null,
    })
  if (input.routing === 'per-key')
    return Effect.fail(new PluginApiError('per-key routing creates threads as an agent: pass agent (its handle) too.', { code: 'mcp-events-per-key-agent' }))
  const sessionId = input.sessionId ?? (caller.kind === 'agent' ? caller.sessionId : undefined)
  return sessionId === undefined
    ? Effect.fail(new PluginApiError('Pass sessionId or agent: this call cannot tell who should receive the events.', { code: 'mcp-events-thread-unknown' }))
    : Effect.succeed({ kind: 'thread', sessionId })
}

/** Any failure that is not already a user-facing PluginApiError becomes one with a recovery hint. */
const asApiError = <A, R>(effect: Effect.Effect<A, unknown, R>): Effect.Effect<A, PluginApiError, R> =>
  Effect.mapError(effect, error =>
    error instanceof PluginApiError
      ? error
      : new PluginApiError(`MCP events failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 500), { code: 'mcp-events-failed' }),
  )

const platform = Layer.mergeAll(Settings.layer(mcpEventsSettings), SecretReferenceResolver.layer, EventsFetch.layer, EventSessions.layer)

const ReceiverLive = Receiver.layer.pipe(Layer.provideMerge(EventStore.layer))

/** Receiver, push streams, delivery and subscription lifecycle, sharing one store and one listener. */
export const McpEventsLive = Layer.mergeAll(Deliverer.layer, Subscriptions.layer).pipe(
  Layer.provideMerge(PushStreams.layer),
  Layer.provideMerge(AgentInboxes.layer),
  Layer.provideMerge(PublicUrl.layer),
  Layer.provideMerge(ReceiverLive),
  Layer.provideMerge(McpServers.layer),
  Layer.provideMerge(platform),
)

export default DshxPlugin.make({
  name: 'dshfiles-mcp-events',
  // The Secret Catalog is read per call (optional server tokens), so it is not a start-up dependency.
  settings: [mcpEventsSettings],
  layer: McpEventsLive,
  apis: [
    Api.bind(mcpEventsApi, {
      status: () => asApiError(Subscriptions.use(subscriptions => subscriptions.status())),
      catalog: input => asApiError(Subscriptions.use(subscriptions => subscriptions.catalog(input.serverId))),
      subscribe: (input, { caller }) =>
        asApiError(
          Effect.flatMap(ownerOf(input, caller), owner =>
            Subscriptions.use(subscriptions =>
              subscriptions.subscribe({
                serverId: input.serverId,
                name: input.name,
                arguments: input.arguments ?? {},
                owner,
                label: input.label,
                ttlMs: input.ttlMs,
                expiresInMs: input.expiresInMs,
                maxEvents: input.maxEvents,
              }),
            ),
          ),
        ),
      agentNote: input =>
        asApiError(
          Effect.gen(function* () {
            const inboxes = yield* AgentInboxes
            const settings = yield* McpEventsSettingsService
            return { note: yield* inboxes.noteOf(input.agent), defaultNote: (yield* settings.get).eventNote }
          }),
        ),
      setAgentNote: input =>
        asApiError(
          Effect.gen(function* () {
            const inboxes = yield* AgentInboxes
            const settings = yield* McpEventsSettingsService
            yield* inboxes.requireAgent(input.agent)
            yield* inboxes.setNote(input.agent, input.note)
            return { note: yield* inboxes.noteOf(input.agent), defaultNote: (yield* settings.get).eventNote }
          }),
        ),
      rollover: input =>
        asApiError(
          Effect.gen(function* () {
            const inboxes = yield* AgentInboxes
            yield* inboxes.requireAgent(input.agent)
            const state = yield* inboxes.rollover(input.agent)
            return { previousInbox: state?.previousInboxes[0] ?? null }
          }),
        ),
      agentChoices: () =>
        Effect.map(
          Effect.flatMap(AgentInboxes, inboxes => inboxes.choices),
          agents => ({ agents }),
        ),
      remove: input => asApiError(Subscriptions.use(subscriptions => subscriptions.remove(input.routeId))),
      threads: input =>
        asApiError(
          Effect.gen(function* () {
            const sessions = yield* EventSessions
            const listed = yield* sessions.list({ limit: 50, includeArchived: false, query: input.query })
            return {
              threads: listed.threads.map(thread => ({ sessionId: thread.sessionId, title: thread.title ?? thread.sessionId, running: thread.running })),
            }
          }),
        ),
    }),
  ],
})
