import { defineHost } from '@dshfiles/dshx/host'
import { seasonalThemeSettings } from './settings.js'

/** The Host half only registers the settings namespace; nothing runs on the Host. */
export default defineHost({
  name: '@dshfiles/seasonal-theme',
  settings: [seasonalThemeSettings],
})
