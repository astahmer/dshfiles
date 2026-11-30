import Schema from '@deepseek-ai/schemastery'
import { defineSettings } from '@dshfiles/dshx/settings'

export const workbenchSettings = defineSettings({
  namespace: 'dshfiles-workbench',
  schema: Schema.object({
    // Decode old saved profiles without exposing an obsolete surface choice.
    // Main content is always tabbed; rightPanel is read only for first-run visibility migration.
    mainSurface: Schema.union(['native', 'workbench']).default('workbench').hidden(),
    rightPanel: Schema.union(['native', 'dock']).default('native').hidden(),
    headerToggle: Schema.boolean().default(false).hidden(),
    bottomPanel: Schema.union([Schema.const('hidden').description('Hidden'), Schema.const('shown').description('Shown below the centre')])
      .default('hidden')
      .description('Show the tabbed bottom pane below the left and centre columns. The right pane remains full height.'),
    rightPaneScope: Schema.union([Schema.const('thread').description('Per thread'), Schema.const('window').description('Shared by every thread')])
      .default('thread')
      .description(
        'Per thread: the right pane reopens only on threads where you left it open, and a new thread starts without it. Shared: one open state for the whole window.',
      ),
    showMainTabs: Schema.boolean()
      .default(true)
      .description('Show the tabs above the thread (b:4v6p). Off: the thread header takes that row and threads switch from the list, ⌘K and the keys.'),
    demoPanels: Schema.boolean()
      .default(false)
      .description('Developer fixtures: offer the Scratchpad and Ticker panels, which count mounts and renders to prove docking never remounts a panel.'),
  }),
  applies: 'live',
})
