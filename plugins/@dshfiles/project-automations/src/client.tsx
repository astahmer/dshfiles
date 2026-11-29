import { lazyView } from '@dshfiles/plugin-ui/components/lazy-view'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { createApiClient, defineClient } from '@dshfiles/dshx/client'
import { jjIntegrationApi } from '@dshfiles/jj-integration/api'
import { EntityLabels } from '@dshfiles/plugin-ui/hooks/entity-labels'
import { PluginQueryProvider } from '@dshfiles/plugin-ui/query'
import { DestinationSections } from '@dshfiles/thread-sidebar/destinations'
import type { CheckoutDestination } from './automation-form.js'
import { PanelGlyph } from './panel-glyph.js'

/** The Automations page loads when it first opens, not at page boot. */
const AutomationsPanel = lazyView(() => import('./automations-panel.js').then(module => module.AutomationsPanel), { label: 'Automations' })

const PANEL_ID = 'project-automations'
/** The Schedules page (the schedule fork): a prompt sent into an existing thread at a set time. */
const SCHEDULES_PANEL_ID = 'schedules'

export default defineClient({
  name: '@dshfiles/project-automations',
  inject: ['slots', 'sessions', 'workspaces', 'uiWorkspace'],
  setup(ctx, decorate, metadata) {
    // The sidebar rail lists this page under Work, beside Backlog and Schedules; without the rail it stays a plain link.
    metadata?.plugin?.add(DestinationSections, {
      panelId: PANEL_ID,
      destination: 'work',
      label: 'Automations',
      description: 'Start a new thread on a schedule or from a webhook.',
      order: 3,
      formerLabels: ['Automations'],
    })
    const projects = () =>
      EntityLabels.projectsOf(ctx.workspaces.list.getSnapshot().items).map(workspace => ({
        projectId: workspace.workspaceId,
        title: workspace.title,
        path: workspace.path,
      }))
    // SAFETY: every id passed here is a sessionId the Host returned from sessions.create for a run.
    const openThread = (sessionId: string) => ctx.uiWorkspace.openSession(sessionId as SessionId)
    // Only threads of a registered project are offered as an automation destination.
    const threads = () => {
      const state = ctx.sessions.list.getSnapshot()
      return state.ids.flatMap(id => {
        const session = state.byId[id]
        if (session === undefined || session.blank || session.parentId !== undefined || session.cwd === undefined) return []
        return [{ sessionId: session.id, title: session.displayTitle }]
      })
    }
    const jj = createApiClient(ctx, jjIntegrationApi)
    // The same answer the New thread row reads. A Host without jj-integration, or a folder outside a repository, hides
    // the workspace picker and leaves each run in the project checkout.
    const loadDestination = async (projectId: string): Promise<CheckoutDestination | null> => {
      try {
        const destination = await jj.destination({ workspaceId: projectId })
        if (destination.vcs === 'none') return null
        return {
          vcs: destination.vcs,
          mainBookmark: destination.targetBookmark ?? null,
          bookmarks: destination.bookmarks,
          remoteBookmarks: destination.remoteBookmarks ?? [],
        }
      } catch {
        return null
      }
    }
    ctx.slots.inject('sidebar.panellist', () =>
      ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 6, label: () => 'Automations' }, PanelGlyph),
    )
    ctx.slots.inject('main', () =>
      ctx.slots.register(
        { name: 'main', key: PANEL_ID },
        decorate(() => (
          <PluginQueryProvider>
            <AutomationsPanel
              openThread={openThread}
              projects={projects}
              threads={threads}
              loadDestination={loadDestination}
              openSchedules={
                ctx.slots.entriesOfSlot('main').some(entry => entry.options.key === SCHEDULES_PANEL_ID)
                  ? () => metadata?.plugin?.layout.openPanel(SCHEDULES_PANEL_ID)
                  : undefined
              }
            />
          </PluginQueryProvider>
        )),
      ),
    )
  },
})
