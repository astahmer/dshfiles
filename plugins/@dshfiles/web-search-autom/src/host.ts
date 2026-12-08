import { WebError } from '@deepseek-ai/dsh-web'
import { SecretReferenceResolver } from '@dshfiles/credential-port/effect'
import { DshxPlugin, hostService } from '@dshfiles/dshx/effect'
import { Settings } from '@dshfiles/dshx/effect/settings'
import { Config, Effect, Layer, Option, Schema } from 'effect'
import { AutomSearchModel, type AutomSearchOptions } from './autom.js'
import { automSearchSettings, type AutomSearchSettings } from './settings.js'

const PROVIDER_ID = 'autom'
const ENV_KEY = 'AUTOM_API_KEY'

const AutomSettings = Settings.Tag<AutomSearchSettings>(automSearchSettings.namespace)

class AutomProviderRegistrationFailed extends Schema.TaggedError<AutomProviderRegistrationFailed>()('AutomProviderRegistrationFailed', {
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return 'Autom search could not register with DSH web search; another plugin may own the "autom" provider. Disable one of them, then restart DSH.'
  }
}

/** Read per search, so a key stored or rotated in the Secret Catalog reaches the next call without a restart. */
const searchOptions = Effect.fn('autom search options')(function* () {
  const settings = yield* Effect.flatMap(AutomSettings, current => current.get)
  const resolver = yield* SecretReferenceResolver
  const environmentValue = yield* Config.option(Config.String(ENV_KEY))
  const apiKey = yield* resolver.resolve({ referenceText: settings.apiKey, environmentValue: Option.getOrUndefined(environmentValue) })
  if (Option.isNone(apiKey) || apiKey.value.trim() === '')
    return yield* Effect.fail(
      new WebError('Autom search needs a key: bind a Secret Catalog alias in Settings or set AUTOM_API_KEY.', 'WEB_PROVIDER_CREDENTIAL_MISSING'),
    )
  return { apiKey: apiKey.value, engines: settings.engines, country: settings.country, language: settings.language } satisfies AutomSearchOptions
})

const SearchProvider = Layer.effectDiscard(
  Effect.gen(function* () {
    const web = yield* hostService('web')
    const options = yield* DshxPlugin.callback(searchOptions)
    yield* Effect.acquireRelease(
      Effect.try({
        try: () =>
          web.registerSearchProvider({
            id: PROVIDER_ID,
            available: () => true,
            search: async (request, signal) => AutomSearchModel.search(request, await options(), signal),
          }),
        catch: cause => new AutomProviderRegistrationFailed({ cause }),
      }),
      dispose => Effect.sync(dispose),
    )
  }),
)

export default DshxPlugin.make({
  name: '@dshfiles/web-search-autom',
  inject: ['web'],
  settings: [automSearchSettings],
  layer: SearchProvider.pipe(Layer.provide(Layer.mergeAll(Settings.layer(automSearchSettings), SecretReferenceResolver.layer))),
})
