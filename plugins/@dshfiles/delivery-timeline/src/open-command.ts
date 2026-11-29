import { Command, type PluginContext } from '@dshfiles/dshx/client'

/** Explicit palette contribution; the plugin scope owns its returned disposer. */
export const registerTimelineCommand = (plugin: Pick<PluginContext, 'add'>, open: () => void): (() => void) =>
  plugin.add(Command, {
    id: '@dshfiles/delivery-timeline.open',
    title: 'Open Delivery timeline',
    keywords: ['github', 'pull request', 'actions', 'checks', 'delivery'],
    run: open,
  })
