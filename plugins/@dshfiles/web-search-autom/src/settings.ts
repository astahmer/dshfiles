import Schema from '@deepseek-ai/schemastery'
import { defineSettings, type SettingsValue } from '@dshfiles/dshx/settings'

export const automSearchSettings = defineSettings({
  namespace: 'dshfiles-web-search-autom',
  schema: Schema.object({
    apiKey: Schema.string().role('secret-ref').default('').description('The Autom API key, as secret:ALIAS. Empty uses AUTOM_API_KEY.'),
    engines: Schema.string()
      .default('auto')
      .description(
        'Engines Autom tries in order until one answers. auto tries Google, then Brave, Bing, DuckDuckGo, Yahoo and Baidu; a comma-separated list such as brave,bing is followed as given.',
      ),
    country: Schema.string().default('').description('Two-letter country code for results, such as us or fr. Empty lets Autom use us.'),
    language: Schema.string().default('').description('Language code for results, such as en or fr. Empty lets Autom use en.'),
  }),
})

export type AutomSearchSettings = SettingsValue<typeof automSearchSettings.schema>
