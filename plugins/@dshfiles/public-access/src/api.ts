import { defineApi, method } from '@dshfiles/dshx/api'
import * as Schema from 'effect/Schema'

const ONLY_WHEN_ASKED = 'Call only when the user asked for this.'

/** A route prefix such as `/hooks`: one or more lowercase path segments, no trailing slash. */
export const routePrefixSchema = Schema.String.check(
  Schema.isPattern(/^(\/[a-z0-9][a-z0-9._-]{0,62}){1,4}$/, { message: 'Use a lowercase path prefix such as "/hooks".' }),
)

export const tunnelStates = ['off', 'starting', 'ready', 'unverified', 'failed'] as const

export const statusSchema = Schema.Struct({
  provider: Schema.String,
  /** off · starting · ready (the public URL answered our probe) · unverified (URL known, probe failed) · failed. */
  state: Schema.Literals(tunnelStates),
  /** The public base URL routes are published under, without a trailing slash; null until known. */
  publicUrl: Schema.NullOr(Schema.String),
  /** What happened, and what to do about it, when the state is not ready. */
  message: Schema.NullOr(Schema.String),
  verifiedAt: Schema.NullOr(Schema.Number),
  router: Schema.Struct({
    state: Schema.Literals(['starting', 'listening', 'port-in-use', 'failed']),
    host: Schema.String,
    port: Schema.NullOr(Schema.Number),
    message: Schema.NullOr(Schema.String),
  }),
  routes: Schema.Array(Schema.Struct({ prefix: Schema.String, owner: Schema.String, target: Schema.String, expiresAt: Schema.Number })),
})
export type PublicAccessStatus = typeof statusSchema.Type

const render = (status: PublicAccessStatus): string =>
  [
    `Provider: ${status.provider}, ${status.state}${status.publicUrl === null ? '' : ` at ${status.publicUrl}`}`,
    status.message === null ? null : status.message,
    `Router: ${status.router.state}${status.router.port === null ? '' : ` on ${status.router.host}:${String(status.router.port)}`}`,
    status.routes.length === 0 ? 'Routes: none' : `Routes: ${status.routes.map(route => `${route.prefix} (${route.owner})`).join(', ')}`,
  ]
    .filter(line => line !== null)
    .join('\n')

/**
 * Public access: one loopback router that serves only the path prefixes plugins register, published through the
 * tunnel the user picks (Cloudflare, Tailscale, manual). Plugins call `expose` with a lease they renew.
 */
export const publicAccessApi = defineApi({
  id: 'public-access',
  version: 1,
  owner: '@dshfiles/public-access',
  methods: {
    status: method({
      description:
        'Public access: the provider (Cloudflare, Tailscale, manual), its state and public URL, what to do when it is not ready, the local router and the published route prefixes. Read-only.',
      input: Schema.Record(Schema.String, Schema.Never),
      output: statusSchema,
      readOnly: true,
      tool: { name: 'public_access_status', readOnly: true, render },
    }),
    expose: method({
      description:
        'Publish one path prefix of a local HTTP service under the public URL, for `leaseMs` (renew it before then). Plugins call this; a loopback target only.',
      input: Schema.Struct({
        prefix: routePrefixSchema,
        target: Schema.String.check(
          Schema.isPattern(/^http:\/\/(127\.0\.0\.1|\[::1\]|localhost):[0-9]{1,5}$/, { message: 'Target a loopback origin such as http://127.0.0.1:8795.' }),
        ),
        leaseMs: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(10_000), Schema.isLessThanOrEqualTo(3_600_000)),
      }),
      output: statusSchema,
    }),
    withdraw: method({
      description: 'Stop publishing one path prefix the caller exposed.',
      input: Schema.Struct({ prefix: routePrefixSchema }),
      output: statusSchema,
    }),
    restart: method({
      description: `Restart the tunnel process (for example after fixing the tunnel token or the Tailscale policy), and probe the public URL again. ${ONLY_WHEN_ASKED}`,
      input: Schema.Struct({ confirm: Schema.Literal(true) }),
      output: statusSchema,
      tool: { name: 'public_access_restart', render },
    }),
  },
})
