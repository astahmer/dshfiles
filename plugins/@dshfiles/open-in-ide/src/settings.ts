import Schema from '@deepseek-ai/schemastery'
import { Settings } from '@dshfiles/dshx/effect/settings'
import { defineSettings, type SettingsValue } from '@dshfiles/dshx/settings'

export const openInIdeSettings = defineSettings({
  namespace: 'dshfiles-open-in-ide',
  schema: Schema.object({
    application: Schema.string()
      .default('Rider')
      .description(
        'macOS application that opens the thread’s folder, by name or path, as `open -a` takes it: Rider, Visual Studio Code, Cursor, Finder… An IDE that already has the folder open brings that window to the front.',
      ),
    headerButton: Schema.boolean().default(true).description('Show the Open in button in each thread’s header. The command palette action stays.'),
  }),
  applies: 'live',
})

export type OpenInIdeSettingsValue = SettingsValue<typeof openInIdeSettings.schema>

export const OpenInIdeSettings = Settings.Tag<OpenInIdeSettingsValue>(openInIdeSettings.namespace)
