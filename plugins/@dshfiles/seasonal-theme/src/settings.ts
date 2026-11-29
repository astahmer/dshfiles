import Schema from '@deepseek-ai/schemastery'
import { defineSettings } from '@dshfiles/dshx/settings'
import { SEASONAL_DEFAULTS } from './activation.js'

/**
 * One switch per decoration, applied live: the Client flips one `<html>` attribute per change, so turning a decoration
 * off never reloads the page. Decorations only show while the Appearance theme in use is the saved theme `christmas`.
 */
export const seasonalThemeSettings = defineSettings({
  namespace: 'dshfiles-seasonal-theme',
  schema: Schema.object({
    enabled: Schema.boolean()
      .default(SEASONAL_DEFAULTS.enabled)
      .description('Decorate DSH while the Appearance theme in use is the saved theme `christmas`. Off removes every decoration.'),
    santaHat: Schema.boolean().default(SEASONAL_DEFAULTS.santaHat).description('A Santa hat on the brand logo in the sidebar header.'),
    composerSnow: Schema.boolean().default(SEASONAL_DEFAULTS.composerSnow).description('A thin cap of snow on the top edge of the composer.'),
    garland: Schema.boolean().default(SEASONAL_DEFAULTS.garland).description('A twinkling garland under the sidebar header.'),
    snowflakeSpinner: Schema.boolean().default(SEASONAL_DEFAULTS.snowflakeSpinner).description('The working spinner of a thread turns as a snowflake.'),
    countdown: Schema.boolean().default(SEASONAL_DEFAULTS.countdown).description('Days left until Christmas in the status strip; hidden after December 25.'),
    snowfall: Schema.boolean()
      .default(SEASONAL_DEFAULTS.snowfall)
      .description('Light snow falling over the whole window. Off by default: the Snow Pines scene already snows.'),
  }),
  applies: 'live',
})
