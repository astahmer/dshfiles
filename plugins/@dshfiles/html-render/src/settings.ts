import Schema from '@deepseek-ai/schemastery'
import { defineSettings } from '@dshfiles/dshx/settings'

export const htmlRenderSettings = defineSettings({
  namespace: 'dshfiles-html-render',
  schema: Schema.object({
    highlightCode: Schema.boolean()
      .default(true)
      .description(
        'Colour the code blocks of new HTML pages that name their language, such as class="language-ts". Pages already published keep their markup.',
      ),
  }),
  applies: 'live',
})

export type HtmlRenderSettingsValue = ReturnType<typeof htmlRenderSettings.schema>
