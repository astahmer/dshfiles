import Schema from '@deepseek-ai/schemastery'
import { defineSettings } from '@dshfiles/dshx/settings'

/**
 * Off is the whole feature off: the Host lets the OS sleep mid-turn, as it did
 * before this bundle. A profile that shares this Host without wanting the
 * inhibitor turns it off here instead of uninstalling the plugin.
 */
export const keepAwakeSettings = defineSettings({
  namespace: 'dshfiles-keep-awake',
  schema: Schema.object({
    enabled: Schema.boolean()
      .default(true)
      .description(
        'Hold one OS sleep inhibitor while this Host runs a turn, a subagent or a background job, released the moment none runs. Disable it to let the machine sleep mid-run.',
      ),
  }),
  applies: 'live',
})

export type KeepAwakeSettingsValue = ReturnType<typeof keepAwakeSettings.schema>
