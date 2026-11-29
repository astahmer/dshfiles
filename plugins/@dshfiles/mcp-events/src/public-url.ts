import { Api, DshxPlugin, HostContext } from '@dshfiles/dshx/effect'
import { createHostApiClient } from '@dshfiles/dshx/host'
import { publicAccessApi } from '@dshfiles/public-access/api'
import { Context, Duration, Effect, Layer, Ref } from 'effect'
import { Receiver } from './receiver.js'
import type { McpEventsSettings } from './settings.js'

const PACKAGE_ID = '@dshfiles/mcp-events'
const HOOKS_PREFIX = '/hooks'
const LEASE_MS = 120_000
const RENEW_EVERY = Duration.seconds(10)
const RETRY_EVERY = Duration.seconds(2)

export type PublicUrlSource = 'manual' | 'public-access' | 'none'

type Published = { readonly url: string | null; readonly note: string | null }

/**
 * Where callbacks are addressed: the manual Public URL setting when set, otherwise the URL of
 * @dshfiles/public-access, which this plugin keeps publishing `/hooks` through (a renewed lease to the receiver).
 */
export class PublicUrl extends Context.Service<
  PublicUrl,
  {
    readonly resolve: (settings: McpEventsSettings) => Effect.Effect<{ readonly url: string; readonly source: PublicUrlSource; readonly note: string | null }>
  }
>()('@dshfiles/mcp-events/PublicUrl') {
  static readonly layer = Layer.effect(
    PublicUrl,
    Effect.gen(function* () {
      const host = yield* HostContext
      const receiver = yield* Receiver
      const publicAccess = Api.client({ contract: publicAccessApi, api: createHostApiClient(host.ctx, publicAccessApi, PACKAGE_ID) })
      const published = yield* Ref.make<Published>({ url: null, note: 'Public access has not answered yet.' })

      const renew = Effect.gen(function* () {
        const listening = yield* receiver.status
        if (listening.state !== 'listening' || listening.boundPort === null)
          return yield* Ref.set(published, { url: null, note: 'The event receiver is not listening yet.' })
        const status = yield* publicAccess.expose({ prefix: HOOKS_PREFIX, target: `http://127.0.0.1:${String(listening.boundPort)}`, leaseMs: LEASE_MS })
        yield* Ref.set(published, {
          url: status.publicUrl,
          note:
            status.publicUrl === null
              ? (status.message ?? `Public access is ${status.state}: pick a provider in Settings › Public access.`)
              : status.state === 'ready'
                ? null
                : status.message,
        })
      }).pipe(
        Effect.catchCause(() =>
          Ref.set(published, {
            url: null,
            note: 'Public access is not installed or not running. Install @dshfiles/public-access, or set Settings › MCP events › Public URL.',
          }),
        ),
        Effect.withSpan('mcp events publish hooks'),
      )

      // Quickly until /hooks is published (the receiver may still be binding), then at the lease's renewal pace.
      const loop = Effect.gen(function* () {
        yield* renew
        const current = yield* Ref.get(published)
        yield* Effect.sleep(current.url === null ? RETRY_EVERY : RENEW_EVERY)
      })
      yield* DshxPlugin.worker(Effect.forever(loop))

      const resolve = (settings: McpEventsSettings) =>
        Effect.gen(function* () {
          const manual = settings.publicUrl.trim()
          if (manual !== '') return { url: manual, source: 'manual' as const, note: null }
          const current = yield* Ref.get(published)
          return current.url === null
            ? { url: '', source: 'none' as const, note: current.note }
            : { url: current.url, source: 'public-access' as const, note: current.note }
        })

      return PublicUrl.of({ resolve })
    }),
  )
}
