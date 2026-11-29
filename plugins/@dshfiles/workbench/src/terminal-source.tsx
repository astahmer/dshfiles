import { EmptyState, Page } from '@dshfiles/plugin-ui/components/page'
import type { DockviewApi } from 'dockview-react'
import type { SidebarResourcePanels } from '@dshfiles/sidebar-right/resource-panels'
import type { NewViewSelection } from './new-view.js'
import { createNativePageAdmission } from './native-page-admission.js'
import type { WorkbenchPanelDefinition, WorkbenchPanelRegistry } from './registry.js'

const TERMINAL_SOURCE_ID = 'dshfiles-workbench.terminal'

/**
 * Explicit launch intents only. Native SidebarRight owns records, Session scope,
 * xterm, PTY allocation, retained bindings, window holds and close cleanup.
 * This adapter owns only a short-lived exact-ID-to-destination handoff.
 */
export const createWorkbenchTerminalSource = (resources: Pick<SidebarResourcePanels, 'openPage' | 'close'>, registry: WorkbenchPanelRegistry) => {
  const admission = createNativePageAdmission(resources, registry)
  const definition: WorkbenchPanelDefinition = {
    id: TERMINAL_SOURCE_ID,
    title: 'Terminal: Terminal',
    allowMultiple: false,
    // This is a launcher, not a repeatable mounted component. Each successful
    // selection creates an independent *native* resource occurrence instead.
    component: () => (
      <Page className="dshx-root" heading="Terminal" description="A shell in the workspace of the thread on screen." scroll>
        <EmptyState role="status">
          No terminal started here. Open a thread that has a workspace, then choose Terminal from New tab again. If it still does not start, turn the terminal
          plugin on in Settings › Plugins.
        </EmptyState>
      </Page>
    ),
  }

  return {
    definition,
    /** Called by the composition root only for explicit picker/open intent. */
    open: (source: WorkbenchPanelDefinition, api: DockviewApi, selection: NewViewSelection = {}): boolean =>
      source.id === TERMINAL_SOURCE_ID && admission.launch('terminal', api, selection),
    /** Run after the native resource definition is registered, before default placement. */
    admit: admission.admit,
    /** Cancel only new, unadmitted launches; existing seated terminals are never closed by reset. */
    clear: admission.clear,
  }
}
