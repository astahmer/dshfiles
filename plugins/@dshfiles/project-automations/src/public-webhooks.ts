import { Api, DshxPlugin, HostContext, hostService } from '@dshfiles/dshx/effect'
import { createHostApiClient } from '@dshfiles/dshx/host'
import { publicAccessApi } from '@dshfiles/public-access/api'
import { Context, Duration, Effect, Layer, Ref } from 'effect'
import { ProjectAutomationsSettingsTag } from './automation-settings.js'
import { WEBHOOK_PATH } from './webhook-route.js'

const PACKAGE_ID = '@dshfiles/project-automations'
const LEASE_MS = 120_000
const RENEW_EVERY = Duration.seconds(20)
const RETRY_EVERY = Duration.seconds(3)

/**
 * Keeps `/automations/webhook` published through @dshfiles/public-access (a renewed lease to the DSH web server's
 * loopback port) and remembers the public URL it answers on. Without Public access, or with the setting off, webhook
 * URLs stay on the DSH web server's own origin.
 */
export class PublicWebhooks extends Context.Service<PublicWebhooks, { readonly publicOrigin: Effect.Effect<string | null> }>()(
  '@dshfiles/project-automations/PublicWebhooks',
) {
  static readonly layer = Layer.effect(
    PublicWebhooks,
    Effect.gen(function* () {
      const host = yield* HostContext
      const web = yield* hostService('webServer')
      const settings = yield* ProjectAutomationsSettingsTag
      const publicAccess = Api.client({ contract: publicAccessApi, api: createHostApiClient(host.ctx, publicAccessApi, PACKAGE_ID) })
      const origin = yield* Ref.make<string | null>(null)

      const renew = Effect.gen(function* () {
        const enabled = (yield* settings.get).publishThroughPublicAccess
        if (!enabled || web.port === undefined) {
          yield* Ref.set(origin, null)
          if (!enabled) yield* publicAccess.withdraw({ prefix: WEBHOOK_PATH }).pipe(Effect.ignore)
          return
        }
        const status = yield* publicAccess.expose({ prefix: WEBHOOK_PATH, target: `http://127.0.0.1:${String(web.port)}`, leaseMs: LEASE_MS })
        yield* Ref.set(origin, status.publicUrl)
      }).pipe(
        // Public access not installed or not running: webhook URLs stay local.
        Effect.catchCause(() => Ref.set(origin, null)),
        Effect.withSpan('project automations publish webhooks'),
      )

      yield* DshxPlugin.worker(
        Effect.forever(
          Effect.gen(function* () {
            yield* renew
            yield* Effect.sleep((yield* Ref.get(origin)) === null ? RETRY_EVERY : RENEW_EVERY)
          }),
        ),
      )
      return PublicWebhooks.of({ publicOrigin: Ref.get(origin) })
    }),
  )
}
