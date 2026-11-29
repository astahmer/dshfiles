import { Option, Schema } from 'effect'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { InputActions } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { useMemo } from 'react'
import { ListTodoIcon } from '@dshfiles/plugin-ui/icons'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { agentsApi } from '@dshfiles/agents/contract'
import { AttentionSubjectOpeners } from '@dshfiles/activity-timeline/attention-openers'
import type { ChatTurnActionExtras } from '@dshfiles/chat/chat-focus'
import { InlineReferences } from '@dshfiles/chat/inline-references'
import { RevisionSections, type RevisionSectionTarget } from '@dshfiles/jj-integration/revision-sections'
import { jjIntegrationApi } from '@dshfiles/jj-integration/api'
import { createApiClient, defineClient, LinkHandler } from '@dshfiles/dshx/client'
import type {} from '@dshfiles/input-trigger/client'
import { EntityKinds, type EntityPreviewProps } from '@dshfiles/input-trigger/entity-registry'
import { EntityLabels } from '@dshfiles/plugin-ui/hooks/entity-labels'
import { PluginQueryProvider } from '@dshfiles/plugin-ui/query'

/** The Backlog page and its editor load when the page first opens, not at page boot. */
const BacklogPanel = lazyView(() => import('./backlog-panel.js').then(module => module.BacklogPanel), { label: 'Backlog' })

import { AgentDispatchProvider } from './agent-dispatch-context.js'
import { AgentComments, type AgentDispatchPort } from './agent-dispatch.js'
import { backlogApi, BacklogViews } from './api.js'
import { ReplyRouting } from './reply-routing.js'
import { BacklogFocusModel } from './backlog-focus.js'
import { BacklogNavigation } from './backlog-navigation.js'
import { BacklogReference } from './backlog-reference.js'
import { BacklogMentions } from './backlog-mentions.js'
import { BacklogMentionChip } from './backlog-mention-chip.js'
import { BacklogMentionDropInput } from './backlog-mention-drop.js'
import { backlogUserTextRule } from './backlog-user-text.js'
import { WorkbenchMainNavigation, workbenchPanels } from '@dshfiles/workbench/registry'
import type { StartThreadPorts } from './backlog-panel.js'
import { lazyView } from '@dshfiles/plugin-ui/components/lazy-view'
import { BACKLOG_PANEL_ID } from './panel-draft.js'
import { backlogInlineReference } from './backlog-inline-reference.js'
import { RevisionBacklinks, ThreadBacklinks } from './backlinks-chips.js'
import { ThreadMenuSections, type ThreadMenuSectionProps } from '@dshfiles/thread-sidebar/thread-menu-sections'
import { MessageQuote } from './message-quote.js'
import { QuoteReplyButton } from './quote-reply-button.js'
import { BacklogReferencePreview } from './backlog-reference-preview.jsx'
import { BacklogNotices, BacklogNoticeToast } from './notices.js'
import {
  defaultTargetFor,
  StartThreadForm,
  type StartThreadCatalog,
  type StartThreadDestination,
  type StartThreadOutcome,
  type StartThreadRequest,
} from './start-thread.js'
import './client.css'

const PANEL_ID = 'dshfiles-backlog-panel' satisfies typeof BACKLOG_PANEL_ID
const backlogCaptureEventSchema = Schema.Struct({ text: Schema.String.check(Schema.isMaxLength(20_000)) })

export default defineClient({
  name: '@dshfiles/backlog',
  inject: ['slots', 'layout', 'sessions', 'workspaces', 'conversation', 'remote', 'remote.session', 'uiWorkspace', 'uiConversation'],
  setup(ctx, decorate, metadata) {
    metadata?.plugin?.add(InlineReferences, backlogInlineReference)
    ctx.effect(() => ctx.uiConversation.userText.register(backlogUserTextRule), 'backlog: sent mentions render as chips')
    const api = createApiClient(ctx, backlogApi)
    const showBacklog = (): void => {
      void BacklogNavigation.show({
        workbench: () => WorkbenchMainNavigation.open(PANEL_ID),
        selectMainPanel: () => {
          // SAFETY: this entry registers PANEL_ID as a main-slot key below.
          ctx.layout.selectPanel(PANEL_ID as MainPanelId)
        },
      }).catch((error: unknown) => {
        console.error('Could not show the Backlog page; open it from the sidebar.', error)
      })
    }
    const openCaptureWith = (text: string): void => {
      BacklogFocusModel.requestCapture(text)
      showBacklog()
    }
    ctx.effect(() => {
      const openCapture = (event: Event): void => {
        if (!(event instanceof CustomEvent)) return
        const capture = Option.getOrNull(Schema.decodeUnknownOption(backlogCaptureEventSchema)(event.detail))
        if (capture === null) return
        event.preventDefault()
        openCaptureWith(capture.text)
      }
      window.addEventListener('dshfiles:backlog-capture', openCapture)
      return () => window.removeEventListener('dshfiles:backlog-capture', openCapture)
    }, 'backlog: command palette capture')
    const agents = createApiClient(ctx, agentsApi)
    const jj = createApiClient(ctx, jjIntegrationApi)
    const startOne = async (request: StartThreadRequest, report: boolean): Promise<StartThreadOutcome> => {
      const failed = (reason: string): StartThreadOutcome => {
        if (report) BacklogNotices.show({ text: reason, kind: 'failure', sessionId: null })
        return { ok: false, reason }
      }
      if (report) BacklogNotices.show({ text: StartThreadForm.starting(request.items), kind: 'progress', sessionId: null })
      const start: Parameters<typeof api.safe.startThread>[0] = {
        ids: request.items.map(item => item.id),
        workspaceId: request.target.kind === 'project' ? request.target.projectId : undefined,
        cwd: request.target.kind === 'cwd' ? request.target.path : undefined,
        isolate: request.checkout === undefined ? undefined : request.checkout.kind === 'own',
        base: request.checkout?.kind === 'own' && request.target.kind === 'project' ? request.checkout.base : undefined,
        agent: request.agent?.handle,
        provider: request.provider ?? undefined,
        model: request.model ?? undefined,
        reasoningEffort: request.reasoningEffort,
        message: request.message === '' ? undefined : request.message,
      }
      const started = await api.safe.startThread(start)
      if (!started.ok) return failed(started.error.message)
      // SAFETY: SessionId is a type-only brand over the Host-minted unique id returned for this request.
      const sessionId = started.value.sessionId as SessionId
      if (request.open) {
        try {
          ctx.uiWorkspace.openSession(sessionId)
        } catch (cause) {
          console.warn(`backlog: thread ${sessionId} could not be opened: ${String(cause)}`)
        }
      }
      if (report) BacklogNotices.show({ text: StartThreadForm.started(request.items), kind: 'success', sessionId: request.open ? null : sessionId })
      return { ok: true, sessionId }
    }
    const startThreadPorts: StartThreadPorts = {
      // The chooser sets an item's project: a registered jj workspace is work in progress, not a project to file into.
      listProjects: () =>
        EntityLabels.projectsOf(ctx.workspaces.list.getSnapshot().items).map(workspace => ({
          id: workspace.workspaceId,
          title: workspace.title,
          path: workspace.path,
        })),
      loadCatalog: async (): Promise<StartThreadCatalog> => {
        const result = await ctx.remote.session.modelCatalog()
        if (!result.ok) throw new Error(result.error.message)
        return StartThreadForm.catalog(result.value)
      },
      loadDestination: async (projectId: string): Promise<StartThreadDestination | null> => {
        // The same answer the New thread row reads; a Host without jj-integration, or a folder outside a repository,
        // leaves the thread to the Host default (its own workspace when a provider claims the project).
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
      },
      listAgents: async () => {
        try {
          const snapshot = await agents.list()
          return snapshot.agents.filter(agent => agent.enabled).map(agent => ({ ...AgentComments.agent(agent), description: agent.description }))
        } catch {
          return []
        }
      },
      start: async (request: StartThreadRequest): Promise<StartThreadOutcome> => {
        const requests = StartThreadForm.requests(request)
        const report = request.notifyInApp ?? true
        if (requests.length === 1) return startOne(requests[0]!, report)

        if (report) BacklogNotices.show({ text: `Starting ${String(requests.length)} threads…`, kind: 'progress', sessionId: null })
        const outcomes: StartThreadOutcome[] = []
        for (const oneRequest of requests) outcomes.push(await startOne(oneRequest, false))
        const started = outcomes.filter((outcome): outcome is Extract<StartThreadOutcome, { readonly ok: true }> => outcome.ok)
        const failed = outcomes.filter((outcome): outcome is Extract<StartThreadOutcome, { readonly ok: false }> => !outcome.ok)
        const text =
          failed.length === 0
            ? `Started ${String(started.length)} threads for ${StartThreadForm.refs(request.items)}`
            : `Started ${String(started.length)} of ${String(requests.length)} threads. ${String(failed.length)} failed: start them again.`
        if (report) BacklogNotices.show({ text, kind: failed.length === 0 ? 'success' : 'failure', sessionId: null })
        const last = started.at(-1)
        return failed.length === 0 && last !== undefined ? { ok: true, sessionId: last.sessionId } : { ok: false, reason: text }
      },
    }
    /**
     * A leading `@handle` in an item comment starts that agent's thread for the item. An unknown or disabled handle,
     * or an agents bundle that is not installed, leaves the comment exactly as it was.
     */
    const dispatchPort: AgentDispatchPort = {
      choices: async () => {
        try {
          const snapshot = await agents.list()
          return snapshot.agents.filter(agent => agent.enabled).map(AgentComments.choice)
        } catch {
          return []
        }
      },
      answerReply: async ({ item, text }) => {
        const catalog = await ctx.remote.session.modelCatalog()
        if (!catalog.ok) return { ok: false, reason: catalog.error.message }
        const generated = await api.safe.generateReply({
          id: item.id,
          text,
          provider: catalog.value.default.provider,
          model: catalog.value.default.model,
        })
        if (!generated.ok) return { ok: false, reason: generated.error.message }
        if (!generated.value.ok) return { ok: false, reason: 'The backlog item no longer exists.' }
        return { ok: true }
      },
      dispatch: async ({ item, text, files, open, smartThreadRouting = true, notificationDelivery = 'in-app', chooseContinuation }) => {
        const mention = AgentComments.mention(text)
        const automatic = mention === null && files.length === 0 && smartThreadRouting
        let task = ''
        let handle = ''
        if (mention !== null) {
          task = mention.task
          handle = mention.handle
        } else {
          if (!automatic) return { kind: 'skipped', reason: 'no-mention' }
          let route: 'reply' | 'thread'
          try {
            const classified = await api.safe.classifyReply({ text })
            route = !classified.ok ? ReplyRouting.keywords(text).route : classified.value.route
          } catch {
            route = ReplyRouting.keywords(text).route
          }
          if (route !== 'thread') return { kind: 'skipped', reason: 'reply-only' }
          task = text
          handle = 'dsh'
        }
        let agent
        try {
          const found = await agents.get({ handle })
          agent = found.agent
        } catch {
          return automatic
            ? { kind: 'failed', reason: 'The agent list did not load, so the reply was not routed. Reply again.' }
            : { kind: 'skipped', reason: 'agents-unavailable' }
        }
        if (agent === null)
          return automatic
            ? { kind: 'failed', reason: 'The @dsh agent was not found, so the reply was not routed. Check the handle and reply again.' }
            : { kind: 'skipped', reason: 'unknown-agent' }
        if (!agent.enabled)
          return automatic
            ? { kind: 'failed', reason: 'The @dsh agent is disabled, so the reply was not routed.' }
            : { kind: 'skipped', reason: 'disabled-agent' }
        if (mention !== null) {
          const candidates = await api.safe.agentContinuationCandidates({ id: item.id, handle })
          if (!candidates.ok) return { kind: 'failed', reason: `Existing threads could not be checked. Reply again. ${candidates.error.message}` }
          if (candidates.value.length > 0) {
            const selection = await chooseContinuation({ agent: AgentComments.choice(agent), threads: candidates.value })
            if (selection.kind === 'cancel') return { kind: 'skipped', reason: 'continuation-cancelled' }
            if (selection.kind === 'existing') {
              const queued = await api.safe.continueAgentThread({
                id: item.id,
                handle,
                sessionId: selection.sessionId,
                text: mention.task || `Continue work on ${BacklogReference.labelOf(item)}: ${item.title}.`,
              })
              if (!queued.ok) return { kind: 'failed', reason: queued.error.message }
              if (open) {
                try {
                  ctx.uiWorkspace.openSession(queued.value.sessionId as SessionId)
                } catch (cause) {
                  console.warn(`backlog: thread ${queued.value.sessionId} could not be opened: ${String(cause)}`)
                }
              }
              if (notificationDelivery === 'system' || notificationDelivery === 'both')
                metadata?.plugin?.notifications.notify({
                  title: 'Backlog thread continued',
                  body: `${BacklogReference.labelOf(item)} · ${item.title}`,
                  onClick: () => ctx.uiWorkspace.openSession(queued.value.sessionId as SessionId),
                })
              BacklogNotices.show({
                text: 'Queued task in existing thread',
                kind: 'success',
                sessionId: open ? null : (queued.value.sessionId as SessionId),
              })
              return { kind: 'dispatched' }
            }
          }
        }
        const projects = startThreadPorts.listProjects()
        const items = [item]
        const systemNotification = notificationDelivery === 'system' || notificationDelivery === 'both'
        const inAppNotification = notificationDelivery === 'in-app' || notificationDelivery === 'both'
        const started = await startThreadPorts.start(
          AgentComments.request({
            items,
            agent,
            task,
            target: defaultTargetFor(items, projects),
            open,
            notifyInApp: inAppNotification,
          }),
        )
        if (!started.ok) return { kind: 'failed', reason: started.reason }
        if (systemNotification)
          metadata?.plugin?.notifications.notify({
            title: 'Backlog thread started',
            body: `${BacklogReference.labelOf(item)} · ${item.title}`,
            // SAFETY: startThread returns a Host-minted Session id, type-only branded by the session controller.
            onClick: () => ctx.uiWorkspace.openSession(started.sessionId as SessionId),
          })
        return { kind: 'dispatched' }
      },
    }
    const mentions = BacklogMentions.createSource({
      section: 'Backlog',
      search: async (query, limit, signal) => BacklogViews.list(await api.list({ query, freshness: 'active', limit }, { signal })).items,
    })
    const PanelView = (props: { readonly panelId?: string; readonly visible?: boolean }): JSX.Element => (
      <PluginQueryProvider>
        <AgentDispatchProvider port={dispatchPort}>
          <BacklogPanel
            panelId={props.panelId}
            visible={props.visible}
            startThread={startThreadPorts}
            listThreads={() => {
              const state = ctx.sessions.list.getSnapshot()
              return state.ids.flatMap(id => {
                const session = state.byId[id]
                if (session === undefined || session.blank || session.parentId !== undefined) return []
                const thread = { id: session.id, title: session.displayTitle, running: session.running, updatedAt: session.updatedAt }
                return [session.cwd === undefined ? thread : { ...thread, cwd: session.cwd }]
              })
            }}
            openThread={sessionId => {
              const session = Object.values(ctx.sessions.list.getSnapshot().byId).find(candidate => candidate?.id === sessionId)
              if (session !== undefined) ctx.uiWorkspace.openSession(session.id)
            }}
            // SAFETY: activity-timeline registers the Inbox as this main-slot key; without it the panel id is simply unknown.
            openInbox={() => ctx.layout.selectPanel('attention-inbox' as MainPanelId)}
            agentForThread={async sessionId => {
              try {
                const result = await agents.threadAgent({ sessionId })
                return result.agent === null ? null : { name: result.agent.name }
              } catch {
                return null
              }
            }}
          />
        </AgentDispatchProvider>
      </PluginQueryProvider>
    )
    const openInBacklog = (id: number | string): void => {
      BacklogFocusModel.request(id)
      showBacklog()
    }
    // An Inbox item about a backlog item opens that item here; the inbox owns the row, this page owns the target.
    metadata?.plugin?.add(AttentionSubjectOpeners, {
      subjectKind: 'backlog-item',
      label: 'backlog item',
      open: subject => {
        const id = Number(subject.id)
        if (!Number.isSafeInteger(id) || id <= 0) return false
        openInBacklog(id)
        return true
      },
    })
    metadata?.plugin?.add(LinkHandler, {
      id: 'dshfiles-backlog.item',
      scheme: 'b',
      open: link => {
        const ref = BacklogReference.parse(link.target)
        if (ref !== undefined) openInBacklog(BacklogReference.requestId(ref))
      },
    })
    const NoticeOverlay = (): JSX.Element => (
      <PluginQueryProvider>
        <BacklogNoticeToast openThread={sessionId => ctx.uiWorkspace.openSession(sessionId)} />
      </PluginQueryProvider>
    )
    const ReferencePreview = (props: EntityPreviewProps): JSX.Element => {
      const ref = BacklogReference.parse(props.id)
      return (
        <PluginQueryProvider>
          {ref === undefined ? (
            <p className="dshx:p-4 dshx:text-xs dshx:text-muted-foreground">This is not a backlog reference. Write one as b:k3f9, or b:12 for an older item.</p>
          ) : (
            <BacklogReferencePreview reference={ref} close={props.close} openInBacklog={openInBacklog} />
          )}
        </PluginQueryProvider>
      )
    }
    // Chat's inline references render written `b:12` as links; the entity registry owns the `@b:` group and the item
    // card of the one shared reference preview those links open.
    metadata?.plugin?.add(EntityKinds, {
      kind: BacklogReference.entityKind,
      label: 'Backlog item',
      order: 30,
      mentionPrefixes: ['b', 'backlog'],
      mentionSource: mentions,
      Preview: decorate(ReferencePreview),
      previewWidth: 'wide',
    })
    ctx.effect(
      () =>
        workbenchPanels().register({
          id: PANEL_ID,
          title: 'Backlog',
          component: decorate(PanelView),
          mainPanelId: PANEL_ID,
          showInContextMenu: true,
          showInEmptyState: true,
        }),
      'backlog: workbench side panel',
    )
    ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 3, label: 'Backlog' }, PanelGlyph))
    ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, decorate(PanelView)))
    ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'dshfiles-backlog-notices', order: 121 }, decorate(NoticeOverlay)))
    ctx.slots.inject('conversation.user.text.node', () =>
      ctx.slots.register({ name: 'conversation.user.text.node', key: 'backlog', priority: 100 }, BacklogMentionChip),
    )
    ctx.slots.inject('conversation.input.overlay', () =>
      ctx.slots.register(
        { name: 'conversation.input.overlay', id: 'dshfiles-backlog-mention-drop' },
        decorate((props: { readonly inputActions: InputActions; readonly sessionId: SessionId }) => {
          const input = useMemo(() => {
            const scope = ctx.sessions.scope(props.sessionId)
            return scope === undefined ? undefined : ctx.conversation.input.for(scope)
          }, [props.sessionId])
          return <BacklogMentionDropInput inputActions={props.inputActions} input={input} />
        }),
      ),
    )
    ctx.slots.inject('conversation.chat.assistant-actions', () =>
      ctx.slots.register(
        { name: 'conversation.chat.assistant-actions', id: 'dshfiles-backlog-quote-reply', order: 80, inject: sessionId => ({ sessionId }) },
        (props: ChatTurnActionExtras & { readonly sessionId: SessionId }) => {
          const text = props.text?.trim() ?? ''
          return text === '' ? null : <QuoteReplyButton onQuote={() => openCaptureWith(MessageQuote.captureText({ text, sessionId: props.sessionId }))} />
        },
      ),
    )
    const plugin = metadata?.plugin
    if (plugin !== undefined) {
      const Backlinks = (props: RevisionSectionTarget): JSX.Element => (
        <PluginQueryProvider>
          <RevisionBacklinks {...props} />
        </PluginQueryProvider>
      )
      plugin.add(RevisionSections, { id: '@dshfiles/backlog/backlinks', order: 10, Component: plugin.bind(Backlinks) })
      // The thread header's ⋯ (thread-sidebar), not a chip in the header row (b:ysaj).
      const ThreadBacklinksSection = (props: ThreadMenuSectionProps): JSX.Element => (
        <PluginQueryProvider>
          <ThreadBacklinks {...props} openItem={openInBacklog} />
        </PluginQueryProvider>
      )
      plugin.add(ThreadMenuSections, { id: '@dshfiles/backlog/thread-backlinks', order: 10, Component: plugin.bind(ThreadBacklinksSection) })
    }
  },
})

/**
 * The Backlog's nav glyph is the Work destination's list glyph, the one its rail item and tab draw, at the nav's 1.5
 * stroke, so the item reads as the same place in all three seats (council round 6, D3).
 */
const PanelGlyph = (props: { readonly size?: number }): JSX.Element => (
  <ListTodoIcon aria-hidden data-backlog-panel-glyph="" size={props.size ?? 18} strokeWidth={1.5} />
)
