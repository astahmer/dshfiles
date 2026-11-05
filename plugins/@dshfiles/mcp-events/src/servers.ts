import { SecretReferenceResolver } from '@dshfiles/credential-port/effect'
import { PluginApiError } from '@dshfiles/dshx/api'
import { Api, HostContext } from '@dshfiles/dshx/effect'
import { createHostApiClient } from '@dshfiles/dshx/host'
import { mcpServersApi } from '@dshfiles/mcp-servers/api'
import { Context, Effect, Layer, Option } from 'effect'
import { type FetchLike, McpEventsConnection, McpWireError } from './mcp-wire.js'
import type { McpEventsSettings } from './settings.js'

/** The fetch used for MCP servers; tests replace it. */
export class EventsFetch extends Context.Service<EventsFetch, { readonly fetch: FetchLike }>()('@dshfiles/mcp-events/EventsFetch') {
  static readonly layer = Layer.succeed(EventsFetch, EventsFetch.of({ fetch: (input, init) => fetch(input, init) }))
}

export type ServerConfig = McpEventsSettings['servers'][number]

export const failApi = (message: string, code: string) => Effect.fail(new PluginApiError(message, { code }))

/** Codes after which reconnecting cannot help: the subscription itself is wrong or refused (SEP-3415 §Error Handling). */
export const PERMANENT_CODES: ReadonlySet<number> = new Set([-32_602, -32_020, -32_023, -32_024, -32_026])

/** A wire failure as a sentence that names the server and what to check. */
export const describeWireError = (serverId: string, error: unknown, publicUrl: string): PluginApiError => {
  if (!(error instanceof McpWireError))
    return error instanceof PluginApiError
      ? error
      : new PluginApiError(`MCP server ${serverId} failed: ${String(error).slice(0, 300)}`, { code: 'mcp-events-server-failed' })
  if (error.kind === 'transport')
    return new PluginApiError(`${error.message} Check the server URL in Settings › MCP events › servers.`, { code: 'mcp-events-server-unreachable' })
  if (error.kind === 'unsupported')
    return new PluginApiError(`MCP server ${serverId} does not advertise MCP Events, so it cannot send events. Use a server that supports them.`, {
      code: 'mcp-events-unsupported',
    })
  if (error.kind === 'http' && (error.status === 401 || error.status === 403))
    return new PluginApiError(
      `MCP server ${serverId} refused the credentials (HTTP ${String(error.status)}). Check its token reference in Settings › MCP events.`,
      { code: 'mcp-events-unauthorized' },
    )
  switch (error.code) {
    case -32_015:
    case -32_027:
      return new PluginApiError(
        `MCP server ${serverId} could not verify the callback on ${publicUrl}: ${error.message}. Make sure Settings › Public access is ready (or your own tunnel forwards that address to the event receiver), then retry.`,
        { code: 'mcp-events-callback-failed' },
      )
    case -32_020:
      return new PluginApiError(
        `MCP server ${serverId} rejected the routing headers (HeaderMismatch): ${error.message}. Its event arguments may have changed; list them again with mcp_events_catalog and retry.`,
        { code: 'mcp-events-header-mismatch' },
      )
    case -32_023:
      return new PluginApiError(`MCP server ${serverId}: ${error.message}. List its events with mcp_events_catalog.`, { code: 'mcp-events-not-found' })
    case -32_024:
      return new PluginApiError(`MCP server ${serverId} does not allow this subscription for this account: ${error.message}`, { code: 'mcp-events-forbidden' })
    case -32_025:
      return new PluginApiError(
        `MCP server ${serverId} hit a limit (${error.message}). Remove subscriptions you no longer need (mcp_events_status lists them), then retry.`,
        { code: 'mcp-events-quota' },
      )
    case -32_026:
      return new PluginApiError(
        `MCP server ${serverId} does not support this: ${error.message}. The event may not offer this delivery mode; check mcp_events_catalog.`,
        { code: 'mcp-events-unsupported' },
      )
    case -32_602:
      return new PluginApiError(`MCP server ${serverId} rejected the request: ${error.message}. Check the arguments against mcp_events_catalog.`, {
        code: 'mcp-events-invalid-arguments',
      })
    default:
      return new PluginApiError(`MCP server ${serverId}: ${error.message}`, { code: 'mcp-events-server-failed' })
  }
}

/** Looks up configured MCP Events servers and opens connections with their resolved token. */
export class McpServers extends Context.Service<
  McpServers,
  {
    readonly find: (settings: McpEventsSettings, serverId: string) => Effect.Effect<ServerConfig, PluginApiError>
    readonly connect: (server: ServerConfig) => Effect.Effect<McpEventsConnection, PluginApiError>
  }
>()('@dshfiles/mcp-events/McpServers') {
  static readonly layer = Layer.effect(
    McpServers,
    Effect.gen(function* () {
      const resolver = yield* SecretReferenceResolver
      const { fetch: fetchImpl } = yield* EventsFetch
      const host = yield* HostContext
      const mcpServers = Api.client({ contract: mcpServersApi, api: createHostApiClient(host.ctx, mcpServersApi, '@dshfiles/mcp-events') })

      /** URL and bearer token from an MCP Servers entry's OAuth sign-in (refreshed there, single-flight). */
      const oauthAccess = (server: ServerConfig) =>
        mcpServers.oauthAccess({ id: server.oauthServer.trim() }).pipe(
          Effect.mapError(error => {
            const detail = error instanceof Error ? error.message : String(error)
            return new PluginApiError(
              `MCP events server ${server.id} uses the sign-in of MCP Servers › ${server.oauthServer}, which is not available: ${detail.slice(0, 300)} Sign in there (or check that @dshfiles/mcp-servers is installed and the entry uses OAuth), then retry.`,
              { code: 'mcp-events-oauth' },
            )
          }),
        )

      const find = Effect.fn('mcp events server config')(function* (settings: McpEventsSettings, serverId: string) {
        const server = settings.servers.find(entry => entry.id === serverId)
        if (server === undefined)
          return yield* failApi(
            `No MCP Events server "${serverId}". Configured: ${settings.servers.map(entry => entry.id).join(', ') || 'none'}. Add it in Settings › MCP events › servers.`,
            'mcp-events-unknown-server',
          )
        return server
      })

      const connect = Effect.fn('mcp events connect')(function* (server: ServerConfig) {
        if (server.oauthServer.trim() !== '') {
          const access = yield* oauthAccess(server)
          const url = server.url.trim() === '' ? access.url : server.url
          if (!URL.canParse(url))
            return yield* failApi(`The URL of MCP server ${server.id} is not valid. Fix it in Settings › MCP events › servers.`, 'mcp-events-bad-server-url')
          return new McpEventsConnection({ url, headers: { authorization: `Bearer ${access.accessToken}` } }, fetchImpl)
        }
        if (!URL.canParse(server.url))
          return yield* failApi(`The URL of MCP server ${server.id} is not valid. Fix it in Settings › MCP events › servers.`, 'mcp-events-bad-server-url')
        const headers: Record<string, string> = {}
        if (server.token.trim() !== '') {
          const token = yield* resolver.resolve({ referenceText: server.token, environmentValue: undefined }).pipe(
            Effect.mapError(
              cause =>
                new PluginApiError(`The token reference of MCP server ${server.id} could not be resolved: ${String(cause).slice(0, 200)}`, {
                  code: 'mcp-events-token',
                }),
            ),
          )
          if (Option.isNone(token) || token.value.trim() === '')
            return yield* failApi(
              `The token reference of MCP server ${server.id} resolves to nothing. Store the secret in the Secret Catalog or fix the reference.`,
              'mcp-events-token',
            )
          headers.authorization = `Bearer ${token.value.trim()}`
        }
        return new McpEventsConnection({ url: server.url, headers }, fetchImpl)
      })

      return McpServers.of({ find, connect })
    }),
  )
}
