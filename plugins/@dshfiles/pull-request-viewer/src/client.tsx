import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { PaletteActions } from '@dshfiles/command-palette/palette-contract'
import { Command, createApiClient, defineClient, useSettings, type PluginContext } from '@dshfiles/dshx/client'
import { lazyView } from '@dshfiles/plugin-ui/components/lazy-view'
import { GitPullRequestIcon } from '@dshfiles/plugin-ui/icons'
import { PluginQueryProvider } from '@dshfiles/plugin-ui/query'
import { pullRequestApi } from '@dshfiles/pull-requests/api'
import { ThreadViewDetails } from '@dshfiles/rich-composer/thread-view-details'
import { ThreadViewsModel } from '@dshfiles/rich-composer/thread-views'
import { DestinationSections } from '@dshfiles/thread-sidebar/destinations'
import type { ReactNode } from 'react'
import { pullRequestViewerApi } from './api.js'
import { ViewerServicesContext, type ThreadChoice, type ThreadLink, type ViewerServices } from './services.js'
import { VIEWER_SETTINGS_DEFAULTS, viewerSettings } from './settings.js'

/** The page and the thread view load when one first opens, not at page boot. */
const views = () => import('./lazy-views.js')
const PullRequestsPage = lazyView(() => views().then(module => module.LazyViews.PullRequestsPage), { label: 'Pull requests' })
const ThreadPullRequestView = lazyView(() => views().then(module => module.LazyViews.ThreadPullRequestView), { label: 'Pull request' })

export const PANEL_ID = 'dshfiles-pull-request-viewer'
/** The thread's Pull request view (a `conversation.view`, shown as a thread-panel page). */
export const VIEW_ID = 'dshfiles-pull-request'
const PAGE_TITLE = 'Pull requests'

const PanelGlyph = (props: { readonly size?: number }): JSX.Element => <GitPullRequestIcon aria-hidden size={props.size ?? 18} strokeWidth={1.6} />
const ViewGlyph = (props: { readonly size?: number | undefined; readonly className?: string | undefined }): JSX.Element => (
  <GitPullRequestIcon aria-hidden size={props.size ?? 16} className={props.className} />
)

const ConnectedPage = (): JSX.Element => {
  // The namespace is unregistered on a Host that predates this plugin: the defaults apply until it restarts.
  const settings = useSettings(viewerSettings)
  return <PullRequestsPage refreshMinutes={settings.value?.listRefreshMinutes ?? VIEWER_SETTINGS_DEFAULTS.listRefreshMinutes} />
}

type LinkView = {
  readonly sessionId: string
  readonly url: string
  readonly repo: string
  readonly number: number
  readonly watching: boolean
  readonly lastKnownState: { readonly state: 'OPEN' | 'CLOSED' | 'MERGED' } | null
}

const threadLinkOf = (link: LinkView): ThreadLink => ({
  sessionId: link.sessionId,
  url: link.url,
  repo: link.repo,
  number: link.number,
  watching: link.watching,
  state: link.lastKnownState?.state ?? null,
})

export default defineClient({
  name: '@dshfiles/pull-request-viewer',
  inject: ['slots', 'sessions', 'uiWorkspace'],
  setup(ctx, decorate, metadata) {
    const plugin: PluginContext | undefined = metadata?.plugin
    const api = createApiClient(ctx, pullRequestViewerApi)
    const links = createApiClient(ctx, pullRequestApi)

    const threadOf = (sessionId: string): ThreadChoice | undefined => {
      const row = Object.values(ctx.sessions.list.getSnapshot().byId).find(candidate => candidate?.id === sessionId)
      return row === undefined ? undefined : { sessionId: row.id, title: row.displayTitle, cwd: row.cwd }
    }
    // SAFETY: every id passed here came from the Host's session list or a link the Host stored for a session.
    const openThread = (sessionId: string): void => ctx.uiWorkspace.openSession(sessionId as SessionId)
    const openPage = (): void => {
      plugin?.layout.openPanel(PANEL_ID)
    }

    const services: ViewerServices = {
      inbox: (input, signal) => api.inbox(input, signal === undefined ? undefined : { signal }),
      stats: (urls, signal) => api.stats({ urls: [...urls] }, signal === undefined ? undefined : { signal }),
      detail: (input, signal) => api.detail(input, signal === undefined ? undefined : { signal }),
      files: (input, signal) => api.files(input, signal === undefined ? undefined : { signal }),
      branch: (cwd, signal) => api.branch({ cwd }, signal === undefined ? undefined : { signal }),
      checkoutTargets: (url, signal) => api.checkoutTargets({ url }, signal === undefined ? undefined : { signal }),
      startThread: input => api.startThread(input),
      links: {
        forThread: async (sessionId, signal) => (await links.list({ sessionId }, signal === undefined ? undefined : { signal })).links.map(threadLinkOf),
        all: async signal => (await links.list({ all: true }, signal === undefined ? undefined : { signal })).links.map(threadLinkOf),
        link: async input => threadLinkOf((await links.link(input)).link),
        unlink: async input => {
          await links.unlink(input)
        },
      },
      threads: () => {
        const state = ctx.sessions.list.getSnapshot()
        return state.ids
          .flatMap(id => {
            const row = state.byId[id]
            return row === undefined || row.blank || row.parentId !== undefined || row.origin === 'subagent' ? [] : [row]
          })
          .sort((left, right) => right.updatedAt - left.updatedAt)
          .map(row => ({ sessionId: row.id, title: row.displayTitle, cwd: row.cwd }))
      },
      thread: threadOf,
      openThread,
      openThreadView: sessionId => {
        openThread(sessionId)
        return ThreadViewsModel.open({ sessionId, viewId: VIEW_ID })
      },
      openPage,
    }
    const provide = (children: ReactNode): JSX.Element => (
      <PluginQueryProvider>
        <ViewerServicesContext.Provider value={services}>{children}</ViewerServicesContext.Provider>
      </PluginQueryProvider>
    )

    // The rail lists the page under Land, after Workspaces, Review, History and Source control.
    plugin?.add(DestinationSections, {
      panelId: PANEL_ID,
      destination: 'land',
      label: PAGE_TITLE,
      description: 'GitHub pull requests involving you.',
      order: 5,
      formerLabels: ['Pull requests', 'PRs'],
    })
    plugin?.add(Command, {
      id: '@dshfiles/pull-request-viewer.open',
      title: PAGE_TITLE,
      keywords: ['pull request', 'pull requests', 'pr', 'prs', 'github', 'review', 'inbox'],
      run: openPage,
    })
    plugin?.add(PaletteActions, {
      id: '@dshfiles/pull-request-viewer/thread-view',
      label: () => 'Show this thread’s pull request',
      aliases: ['pull request', 'pr', 'linked pull request', 'link pull request', 'github'],
      icon: <GitPullRequestIcon className="dshx:size-4" />,
      group: 'action',
      // Without a thread panel the view is a tab of the thread header already; the palette would open nothing.
      isAvailable: context => context.thread !== null && ThreadViewsModel.hosted(),
      run: context => {
        if (context.thread !== null) services.openThreadView(context.thread.id)
      },
    })
    plugin?.add(ThreadViewDetails, {
      viewId: VIEW_ID,
      description: () => 'The pull requests linked to this thread: description, reviews, checks and diff.',
      icon: ViewGlyph,
    })

    ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 45, label: () => PAGE_TITLE }, PanelGlyph))
    ctx.slots.inject('main', () =>
      ctx.slots.register(
        { name: 'main', key: PANEL_ID },
        decorate(() => provide(<ConnectedPage />)),
      ),
    )
    ctx.slots.inject('conversation.view', () =>
      ctx.slots.register(
        { name: 'conversation.view', id: VIEW_ID, order: 13, label: () => 'Pull request', inject: sessionId => ({ sessionId }) },
        decorate((props: { readonly sessionId: string }) => provide(<ThreadPullRequestView sessionId={props.sessionId} />)),
      ),
    )
  },
})
