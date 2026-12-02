import Schema from '@deepseek-ai/schemastery'
import { defineSettings, type SettingsValue } from '@dshfiles/dshx/settings'

export const VIEWER_SETTINGS_DEFAULTS = { autoLinkBranchPullRequests: false, listRefreshMinutes: 5 } as const

export const viewerSettings = defineSettings({
  namespace: 'dshfiles-pull-request-viewer',
  schema: Schema.object({
    autoLinkBranchPullRequests: Schema.boolean()
      .default(VIEWER_SETTINGS_DEFAULTS.autoLinkBranchPullRequests)
      .description(
        'When a thread’s turn ends, link the open pull request of its jj bookmark or git branch to the thread. Off by default: each check runs jj or git and one gh call (at most every five minutes per thread). A pull request you unlink is not linked again.',
      ),
    listRefreshMinutes: Schema.natural()
      .max(60)
      .default(VIEWER_SETTINGS_DEFAULTS.listRefreshMinutes)
      .description('How often the Pull requests page reads GitHub again while it is on screen. 0 reads only when you open it or press Refresh.'),
  }),
  applies: 'live',
})

export type ViewerSettingsValue = SettingsValue<typeof viewerSettings.schema>
