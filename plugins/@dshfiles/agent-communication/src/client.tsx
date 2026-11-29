import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import { defineClient } from '@dshfiles/dshx/client'
import { PluginQueryProvider } from '@dshfiles/plugin-ui/query'
import { AgentCommunicationPanel } from './agent-communication-panel.js'
import { AGENT_COMMUNICATION_LOCALE_NAMESPACE, agentCommunicationLocale } from './locales.js'
import { PanelGlyph } from './panel-glyph.js'

const PANEL_ID = 'agent-communication'


export default defineClient({
  name: '@dshfiles/agent-communication',
  locales: [agentCommunicationLocale],
  inject: ['slots', 'sessions', 'workspaces'],
  setup(ctx, decorate) {
    const translate = ctx.locale.bind(AGENT_COMMUNICATION_LOCALE_NAMESPACE)
    const label = (): string => translate('messages')
    ctx.slots.inject('sidebar.panellist', () =>
      ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 4, label, locale: AGENT_COMMUNICATION_LOCALE_NAMESPACE }, PanelGlyph),
    )
    ctx.slots.inject('main', () =>
      ctx.slots.register(
        { name: 'main', key: PANEL_ID, locale: AGENT_COMMUNICATION_LOCALE_NAMESPACE },
        decorate(props => (
          <PluginQueryProvider>
            <AgentCommunicationPanel sessions={ctx.sessions} t={props.t} workspaces={ctx.workspaces} />
          </PluginQueryProvider>
        )),
      ),
    )
  },
})
