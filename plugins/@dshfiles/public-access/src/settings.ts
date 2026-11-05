import Schema from '@deepseek-ai/schemastery'
import { Settings } from '@dshfiles/dshx/effect/settings'
import { defineSettings, type SettingsValue } from '@dshfiles/dshx/settings'

export const providers = ['off', 'cloudflare-quick', 'cloudflare-named', 'tailscale-funnel', 'tailscale-serve', 'manual'] as const
export type Provider = (typeof providers)[number]

export const publicAccessSettings = defineSettings({
  namespace: 'dshfiles-public-access',
  schema: Schema.object({
    provider: Schema.union([
      Schema.const('off').description('Off: nothing is published'),
      Schema.const('cloudflare-quick').description(
        'Cloudflare quick tunnel: a random https://….trycloudflare.com address, no account; it changes on every start',
      ),
      Schema.const('cloudflare-named').description('Cloudflare named tunnel: your own stable hostname, with a tunnel token from the Cloudflare dashboard'),
      Schema.const('tailscale-funnel').description(
        'Tailscale Funnel: https://<machine>.<tailnet>.ts.net, reachable from the internet (needs Funnel allowed in your tailnet policy)',
      ),
      Schema.const('tailscale-serve').description('Tailscale Serve: https://<machine>.<tailnet>.ts.net, reachable only from your own tailnet devices'),
      Schema.const('manual').description('Manual: a URL you run yourself (ngrok, a reverse proxy…) that forwards to the router port below'),
    ])
      .default('off')
      .description(
        'How the public routes other plugins register (such as MCP events webhooks) reach the internet. Only those routes are published, never the DSH UI.',
      ),
    port: Schema.natural().max(65_535).default(8796).description('Loopback port of the public router every provider forwards to. 0 picks any free port.'),
    manualUrl: Schema.string().default('').description('Manual provider: the public HTTPS address that forwards to http://127.0.0.1:<router port>.'),
    cloudflaredPath: Schema.string().default('cloudflared').description('The cloudflared executable: a name on PATH or an absolute path.'),
    cloudflareToken: Schema.string()
      .role('secret-ref')
      .default('')
      .description('Cloudflare named tunnel: the tunnel token as a secret reference (secret:ALIAS). Never store the token itself here.'),
    cloudflareHostname: Schema.string()
      .default('')
      .description(
        'Cloudflare named tunnel: the public hostname routed to http://127.0.0.1:<router port> in the Cloudflare dashboard, e.g. events.example.com.',
      ),
    tailscalePath: Schema.string().default('tailscale').description('The tailscale executable: a name on PATH or an absolute path.'),
    tailscaleHttpsPort: Schema.union([Schema.const(443), Schema.const(8443), Schema.const(10_000)])
      .default(443)
      .description('Tailscale: the HTTPS port to publish on. Funnel only allows 443, 8443 and 10000.'),
  }),
  applies: 'live',
})

export type PublicAccessSettings = SettingsValue<typeof publicAccessSettings.schema>

export const PublicAccessSettingsService = Settings.Tag<PublicAccessSettings>(publicAccessSettings.namespace)

/** The part of the settings that decides which tunnel runs; anything else never restarts it. */
export type TunnelConfig = {
  readonly provider: Provider
  readonly manualUrl: string
  readonly cloudflaredPath: string
  readonly cloudflareToken: string
  readonly cloudflareHostname: string
  readonly tailscalePath: string
  readonly tailscaleHttpsPort: number
}

const tunnelConfigOf = (settings: PublicAccessSettings): TunnelConfig => ({
  provider: settings.provider,
  manualUrl: settings.manualUrl.trim(),
  cloudflaredPath: settings.cloudflaredPath.trim() || 'cloudflared',
  cloudflareToken: settings.cloudflareToken.trim(),
  cloudflareHostname: settings.cloudflareHostname.trim(),
  tailscalePath: settings.tailscalePath.trim() || 'tailscale',
  tailscaleHttpsPort: settings.tailscaleHttpsPort,
})

const sameTunnelConfig = (left: TunnelConfig, right: TunnelConfig): boolean =>
  left.provider === right.provider &&
  left.manualUrl === right.manualUrl &&
  left.cloudflaredPath === right.cloudflaredPath &&
  left.cloudflareToken === right.cloudflareToken &&
  left.cloudflareHostname === right.cloudflareHostname &&
  left.tailscalePath === right.tailscalePath &&
  left.tailscaleHttpsPort === right.tailscaleHttpsPort

/** A usable https base URL, without credentials, query or fragment, and without a trailing slash; or a sentence saying why not. */
const httpsBase = (value: string): { readonly url: string } | { readonly problem: string } => {
  if (value === '') return { problem: 'No URL is set.' }
  if (!URL.canParse(value)) return { problem: `"${value.slice(0, 120)}" is not a URL. Use e.g. https://events.example.com.` }
  const url = new URL(value)
  if (url.protocol !== 'https:') return { problem: 'The public URL must use https://.' }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '')
    return { problem: 'The public URL must not contain credentials, a query or a fragment.' }
  return { url: `${url.origin}${url.pathname.replace(/\/+$/, '')}` }
}

/** How the settings map onto the router and the tunnel. */
export class PublicAccessModel {
  static readonly tunnelConfigOf = tunnelConfigOf
  static readonly sameTunnelConfig = sameTunnelConfig
  static readonly httpsBase = httpsBase
}
