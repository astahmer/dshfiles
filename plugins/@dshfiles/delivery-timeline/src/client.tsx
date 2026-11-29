import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { createApiClient, defineClient } from '@dshfiles/dshx/client'
import { GitPullRequestIcon } from '@dshfiles/plugin-ui/icons'
import { PluginQueryProvider } from '@dshfiles/plugin-ui/query'
import { workbenchPanels } from '@dshfiles/workbench/registry'
import { deliveryTimelineApi } from './api.js'
import { TimelinePanel } from './panel.js'
import { registerTimelineCommand } from './open-command.js'

const PANEL = 'dshfiles-delivery-timeline'
export default defineClient({
  name: '@dshfiles/delivery-timeline',
  inject: ['slots', 'uiWorkspace'],
  setup(ctx, decorate, metadata) {
    const plugin = metadata?.plugin
    if (plugin !== undefined) registerTimelineCommand(plugin, () => plugin.layout.openPanel(PANEL))
    const api = createApiClient(ctx, deliveryTimelineApi)
    const Panel = decorate(() => (
      <PluginQueryProvider>
        <TimelinePanel api={api} openThread={id => ctx.uiWorkspace.openSession(SessionId(id))} />
      </PluginQueryProvider>
    ))
    ctx.effect(
      () => workbenchPanels().register({ id: `main/${PANEL}`, title: 'Delivery timeline', mainPanelId: PANEL, component: Panel }),
      'delivery timeline: workbench view',
    )
    ctx.slots.inject('sidebar.panellist', () =>
      ctx.slots.register({ name: 'sidebar.panellist', id: PANEL, order: 6, label: () => 'Delivery timeline' }, () => (
        <GitPullRequestIcon size={18} aria-hidden />
      )),
    )
    ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL }, Panel))
  },
})
