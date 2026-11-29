import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import { defineClient } from '@dshfiles/dshx/client'
import { PluginQueryProvider } from '@dshfiles/plugin-ui/query'
import { AGENTSVIEW_LOCALE_NAMESPACE, agentsviewLocale } from './locales.js'
import { AgentSessionsPanel } from './panel.js'
import { PanelGlyph } from './panel-glyph.js'

const PANEL_ID = 'dshfiles-agentsview'


export default defineClient({
  name: '@dshfiles/agentsview',
  locales: [agentsviewLocale],
  inject: ['slots'],
  setup(ctx, decorate) {
    const translate = ctx.locale.bind(AGENTSVIEW_LOCALE_NAMESPACE)
    ctx.slots.inject('sidebar.panellist', () =>
      ctx.slots.register(
        { name: 'sidebar.panellist', id: PANEL_ID, order: 7, label: () => translate('title'), locale: AGENTSVIEW_LOCALE_NAMESPACE },
        PanelGlyph,
      ),
    )
    ctx.slots.inject('main', () =>
      ctx.slots.register(
        { name: 'main', key: PANEL_ID, locale: AGENTSVIEW_LOCALE_NAMESPACE },
        decorate(props => (
          <PluginQueryProvider>
            <AgentSessionsPanel t={props.t} />
          </PluginQueryProvider>
        )),
      ),
    )
  },
})
