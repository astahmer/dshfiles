import Schema from '@deepseek-ai/schemastery'
import { Settings } from '@dshfiles/dshx/effect/settings'
import { defineSettings, type SettingsValue } from '@dshfiles/dshx/settings'
import { DEFAULT_EVENT_NOTE } from './render.js'

export const mcpEventsSettings = defineSettings({
  namespace: 'dshfiles-mcp-events',
  schema: Schema.object({
    publicUrl: Schema.string()
      .default('')
      .description(
        'Leave empty to publish through Settings › Public access (Cloudflare tunnel, Tailscale Funnel…). Set it only when you run your own proxy that forwards <url>/hooks/… to the event receiver below, e.g. https://events.example.com.',
      ),
    preferPush: Schema.boolean()
      .default(true)
      .description(
        'Use push delivery (one held connection per subscription, no public URL needed) when the server offers it. Off: always use webhook delivery through the public URL.',
      ),
    eventNote: Schema.string()
      .role('textarea')
      .default(DEFAULT_EVENT_NOTE)
      .description(
        'Default text shown before events. The receiving agent’s note (Agents › Events) overrides it, including in existing threads. Empty shows no default note.',
      ),
    inboxRolloverEvents: Schema.natural()
      .default(0)
      .description(
        'Start a fresh inbox thread for an agent after this many event messages; the new one is told where the old one is. 0 keeps one inbox (DSH compaction keeps its context in bounds).',
      ),
    host: Schema.string().default('127.0.0.1').description('Address the event receiver listens on. Keep loopback and point your tunnel at it.'),
    allowNonLoopback: Schema.boolean()
      .default(false)
      .description('Allow a non-loopback listen address. Anything on that network can then reach the receiver; signatures and tokens still apply.'),
    port: Schema.natural().max(65_535).default(8795).description('Port the event receiver listens on. 0 picks any free port (the status shows which).'),
    servers: Schema.array(
      Schema.object({
        id: Schema.string().description('Short name the agent uses, e.g. "github".'),
        url: Schema.string()
          .default('')
          .description('The MCP server endpoint (Streamable HTTP), e.g. https://events.example.com/mcp. May stay empty when oauthServer is set.'),
        token: Schema.string()
          .role('secret-ref')
          .default('')
          .description('Bearer token as a secret reference (secret:ALIAS); empty sends no Authorization header.'),
        oauthServer: Schema.string()
          .default('')
          .description(
            'Use the OAuth sign-in of this MCP Servers entry (its id) for the token, and its URL when url is empty. Sign in once in MCP Servers; the same sign-in then also gives agents its tools (for a chat bridge, its send tool).',
          ),
      }),
    )
      .default([])
      .description('MCP servers that offer MCP Events. Each subscription names one by id.'),
  }),
  applies: 'live',
})

export type McpEventsSettings = SettingsValue<typeof mcpEventsSettings.schema>

export const McpEventsSettingsService = Settings.Tag<McpEventsSettings>(mcpEventsSettings.namespace)

/** What the receiver binds; changing anything else never restarts it. */
export type ListenConfig = { readonly host: string; readonly allowNonLoopback: boolean; readonly port: number }

const listenConfigOf = (settings: McpEventsSettings): ListenConfig => ({
  host: settings.host.trim() || '127.0.0.1',
  allowNonLoopback: settings.allowNonLoopback,
  port: settings.port,
})

const sameListenConfig = (left: ListenConfig, right: ListenConfig): boolean =>
  left.host === right.host && left.allowNonLoopback === right.allowNonLoopback && left.port === right.port

const isLoopbackHost = (host: string): boolean => host === '127.0.0.1' || host === '::1' || host === 'localhost'

/** Problems with the public URL, as a sentence the user can act on; undefined when it is usable. */
const publicUrlProblem = (value: string): string | undefined => {
  const trimmed = value.trim()
  if (trimmed === '') return 'No public URL yet: pick a provider in Settings › Public access (or set Settings › MCP events › Public URL), then retry.'
  if (!URL.canParse(trimmed)) return `The public URL "${trimmed.slice(0, 120)}" is not a URL. Use e.g. https://events.example.com.`
  const url = new URL(trimmed)
  if (url.protocol !== 'https:') return 'The public URL must use https://; MCP Events and most senders refuse plain HTTP callbacks.'
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '')
    return 'The public URL must not contain credentials, a query or a fragment.'
  return undefined
}

/** `https://host/base` + `/hooks/<id>`, keeping any base path the tunnel adds. */
const callbackUrl = (publicUrl: string, routeKey: string): string => {
  const url = new URL(publicUrl.trim())
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/hooks/${routeKey}`
  return url.href
}

/** How the settings map onto the listener and public callback URLs. */
export class EventsSettingsModel {
  static readonly listenConfigOf = listenConfigOf
  static readonly sameListenConfig = sameListenConfig
  static readonly isLoopbackHost = isLoopbackHost
  static readonly publicUrlProblem = publicUrlProblem
  static readonly callbackUrl = callbackUrl
}
