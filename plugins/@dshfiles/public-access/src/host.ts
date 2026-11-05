import { SecretReferenceResolver } from '@dshfiles/credential-port/effect'
import { type ApiCaller, PluginApiError } from '@dshfiles/dshx/api'
import { Api, DshxPlugin } from '@dshfiles/dshx/effect'
import { DshChildProcessSpawner } from '@dshfiles/dshx/effect/child-process-spawner'
import { Settings } from '@dshfiles/dshx/effect/settings'
import { Effect, Layer } from 'effect'
import { type PublicAccessStatus, publicAccessApi } from './api.js'
import { Router } from './router.js'
import { publicAccessSettings } from './settings.js'
import { Tunnel } from './tunnel.js'

const status = Effect.fn('public access status')(function* () {
  const router = yield* Router
  const tunnel = yield* Tunnel
  return { ...(yield* tunnel.status), router: yield* router.status, routes: yield* router.routes } satisfies PublicAccessStatus
})

/** Only another Host plugin may publish routes; the owner is its package id, so it cannot withdraw someone else's. */
const ownerOf = (caller: ApiCaller): Effect.Effect<string, PluginApiError> =>
  caller.kind === 'plugin'
    ? Effect.succeed(caller.packageId)
    : Effect.fail(
        new PluginApiError('Only a DSH Host plugin can publish a route. Use the plugin that owns the service (for example MCP events).', {
          code: 'public-access-plugin-only',
        }),
      )

const platform = Layer.mergeAll(Settings.layer(publicAccessSettings), SecretReferenceResolver.layer, DshChildProcessSpawner.layer)

export const PublicAccessLive = Tunnel.layer.pipe(Layer.provideMerge(Router.layer), Layer.provideMerge(platform))

export default DshxPlugin.make({
  name: 'dshfiles-public-access',
  inject: ['subprocess'],
  settings: [publicAccessSettings],
  layer: PublicAccessLive,
  apis: [
    Api.bind(publicAccessApi, {
      status: () => status(),
      expose: (input, { caller }) =>
        Effect.gen(function* () {
          const owner = yield* ownerOf(caller)
          const router = yield* Router
          const taken = (yield* router.routes).find(route => route.prefix === input.prefix && route.owner !== owner)
          if (taken !== undefined)
            return yield* Effect.fail(
              new PluginApiError(`${input.prefix} is already published by ${taken.owner}. Pick another prefix.`, { code: 'public-access-prefix-taken' }),
            )
          yield* router.expose({ prefix: input.prefix, target: input.target, owner, leaseMs: input.leaseMs })
          return yield* status()
        }),
      withdraw: (input, { caller }) =>
        Effect.gen(function* () {
          const owner = yield* ownerOf(caller)
          yield* Effect.flatMap(Router, router => router.withdraw({ prefix: input.prefix, owner }))
          return yield* status()
        }),
      restart: () => Effect.flatMap(Tunnel, tunnel => tunnel.restart).pipe(Effect.andThen(status())),
    }),
  ],
})
