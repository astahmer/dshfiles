import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { defineClient } from '@dshfiles/dshx/client'
import { PluginQueryProvider } from '@dshfiles/plugin-ui/query'
import { AccessSection } from './access-section.js'

export default defineClient({
  name: '@dshfiles/public-access',
  inject: ['slots'],
  setup(ctx, decorate) {
    ctx.slots.inject('settings.section', () =>
      ctx.slots.register(
        {
          name: 'settings.section',
          registrant: '@dshfiles/public-access',
          id: 'dshfiles-public-access',
          order: 38,
          label: () => 'Public access',
        },
        decorate(() => (
          <PluginQueryProvider>
            <AccessSection />
          </PluginQueryProvider>
        )),
      ),
    )
  },
})
