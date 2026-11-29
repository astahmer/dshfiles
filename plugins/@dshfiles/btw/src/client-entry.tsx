import { usePhoneThreadTool } from '@dshfiles/rich-composer/phone-thread-menu'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-resources/client'
import type { ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { ConversationViewsProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { CommandClaim, InputTriggerSource } from '@dshfiles/input-trigger/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { PropsRenderFactories, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { PaletteActions } from '@dshfiles/command-palette/palette-contract'
import { defineClient } from '@dshfiles/dshx/client'
import { ComposerBar, ComposerMoreItems } from '@dshfiles/rich-composer/composer-more'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@dshfiles/plugin-ui/components/ui/tooltip'
import { MessageCircleQuestionIcon } from '@dshfiles/plugin-ui/icons'
import { useSelector } from '@dshfiles/plugin-ui/machine'
import { PluginQueryProvider } from '@dshfiles/plugin-ui/query'
import { useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { Option, Schema } from 'effect'
import { BTW_LOCALE_NAMESPACE, btwLocale, type BtwKey } from './locales.js'
import { createBtwSource } from './btw-source.js'
import { mainViewThreadId } from './main-view-thread.js'
import { PrefixCacheReader } from './prefix-cache.js'
import { SideChatModel, startSideChat, type ModelRoute, type SideChatActor } from './side-chat-machine.js'
import { SideQuestionDialog } from './side-question-dialog.js'

const TAB_ID = '@dshfiles/btw'
const TAB_KIND = 'btwchat'
const ADDRESS_PREFIX = 'dsh-resource://btwchat/session/'
const CONVERSATION_SLOT = 'dshfiles.btw.conversation'
const ASK_SHORTCUT_ID = 'btw.askSideQuestion'
const ASK_SHORTCUT = { code: 'Slash', modifiers: ['primary', 'alt'] } as const

interface SideChatResource {
  readonly childId: SessionId
  readonly reference: SessionReference
}

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    /** A /btw side chat retained by its right-sidebar tab, and while it is forked and asked. */
    btwSideChat: unknown
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface ResourceProtocolMap {
    btwchat: SideChatResource
  }
  interface SlotMap {
    /** Session-scoped Conversation of one /btw side chat, hosted by its right-sidebar tab. */
    'dshfiles.btw.conversation': {
      kind: 'single'
      scope: 'session'
    }
  }
}

const addressOf = (childId: string): string => `${ADDRESS_PREFIX}${encodeURIComponent(childId)}`
const childIdOf = (address: string): string | undefined =>
  address.startsWith(ADDRESS_PREFIX) ? decodeURIComponent(address.slice(ADDRESS_PREFIX.length)) || undefined : undefined

const routeSchema = Schema.Struct({
  provider: Schema.String.check(Schema.isMinLength(1)),
  model: Schema.String.check(Schema.isMinLength(1)),
  reasoningEffort: Schema.optional(Schema.String),
})
const selectionSchema = Schema.Struct({
  next: Schema.optional(Schema.NullOr(routeSchema)),
  lastUsed: Schema.optional(Schema.NullOr(routeSchema)),
})
const closeHandlerSchema = Schema.Struct({ registerCloseHandler: Schema.instanceOf(Function) })

interface CloseHandlerHost {
  registerCloseHandler(kind: string, handler: (sessionId: SessionId, tab: { readonly contentId: string }) => void): () => void
}
// The concrete right-sidebar controller has it; the typed `ISidebarRight` face does not.
const hasCloseHandlers = (value: unknown): value is CloseHandlerHost => Schema.is(closeHandlerSchema)(value)
const isShortcutCommandId = (value: string): value is ShortcutCommandId => /^[a-z][a-zA-Z0-9-]*(?:\.[a-zA-Z][a-zA-Z0-9-]*)+$/u.test(value)

/** Live side chats of this page, by fork id: the tab's close and the panel header find their flow here. */
const sideChats = new Map<string, SideChatActor>()

/** The side question's glyph in the `/` menu, at the menu's numeric icon size. */
const BtwMenuIcon = (props: { readonly size?: number | undefined; readonly className?: string | undefined }): ReactNode => (
  <MessageCircleQuestionIcon aria-hidden size={props.size ?? 14} strokeWidth={1.5} {...(props.className === undefined ? {} : { className: props.className })} />
)

const FixedChatView = (props: ConversationViewsProps): ReactNode => props.renderSlot('conversation.session', { view: 'chat' })

const SideChatConversation = (props: PropsRuntime<typeof CONVERSATION_SLOT> & PropsRenderFactories): ReactNode =>
  props.renderFactorySlot('conversation.content', { variant: 'embedded', phase: 'active', hero: false }, { slots: { views: FixedChatView } })

type Translate = (key: BtwKey, params?: Record<string, string | number>) => string

const CacheReading = (props: { readonly reference: SessionReference; readonly t: Translate }): ReactNode => {
  const source = props.reference.binding.eventSource
  const read = useMemo(() => {
    const reader = new PrefixCacheReader()
    return () => reader.read(source.getSnapshot())
  }, [source])
  const reading = useSyncExternalStore(listener => source.subscribe(listener), read)
  if (reading === undefined) return <span>{props.t('cacheWaiting')}</span>
  return (
    <TooltipProvider delayDuration={500}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span data-testid="dshfiles-btw-cache">{props.t('cache', { share: Math.round(reading.cacheReadShare * 100) })}</span>
        </TooltipTrigger>
        <TooltipContent>{`${String(reading.cacheReadTokens)} cached / ${String(reading.inputTokens)} uncached input tokens`}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

const SideChatStatus = (props: { readonly actor: SideChatActor; readonly t: Translate }): ReactNode => {
  const state = useSelector(props.actor, snapshot => (snapshot.matches('failed') ? `failed:${snapshot.context.error ?? ''}` : String(snapshot.value)))
  if (!state.startsWith('failed:')) return state === 'asking' ? <span>{props.t('thinking')}</span> : null
  return (
    <span className="dshx:flex dshx:items-center dshx:gap-2 dshx:text-destructive">
      {props.t('failed', { reason: state.slice('failed:'.length) })}
      <Button size="sm" variant="ghost" className="dshx:h-6 dshx:px-2 dshx:text-xs" onClick={() => props.actor.send({ type: 'dismiss' })}>
        {props.t('dismiss')}
      </Button>
    </span>
  )
}

export default defineClient({
  name: '@dshfiles/btw',
  locales: [btwLocale],
  inject: ['slots', 'sessions', 'workspaces', 'remote', 'remote.session', 'inputTriggers', 'resources', 'sidebarRight', 'sidebarRightTabs', 'shortcuts'],
  setup(ctx, _decorate, metadata) {
    const t: Translate = (key, params) => ctx.locale.bind(BTW_LOCALE_NAMESPACE)(key, params)

    const routeOf = (sessionId: SessionId): ModelRoute | null => {
      const face = ctx.sessions.binding(sessionId)?.session.projections.faceOf('modelSelection')
      const parsed = Schema.decodeUnknownOption(selectionSchema)(face?.getSnapshot())
      if (Option.isNone(parsed)) return null
      return parsed.value.next ?? parsed.value.lastUsed ?? null
    }

    const startBtw = (sourceId: SessionId, question: string): SideChatActor => {
      const actor = startSideChat({
        sourceId,
        question,
        route: routeOf(sourceId),
        ports: {
          // No `atSeq`: the Host cuts at the latest completed turn, the prefix the provider has already cached.
          fork: async () => {
            const childId = await ctx.sessions.fork({ sessionId: sourceId })
            sideChats.set(childId, actor)
            return childId
          },
          configure: async input => {
            const childId = ctx.sessions.list.getSnapshot().ids.find(id => id === input.childId)
            if (childId === undefined) throw new Error('the side chat thread is not listed')
            const renamed = await ctx.remote.session.rename({ sessionId: childId, title: input.title })
            if (!renamed.ok) throw new Error(renamed.error.message)
            if (input.route === null) return
            const { reasoningEffort, ...route } = input.route
            const selected = await ctx.remote.session.selectModel(
              reasoningEffort === undefined ? { sessionId: childId, ...route } : { sessionId: childId, ...route, reasoningEffort },
            )
            if (!selected.ok) throw new Error(selected.error.message)
          },
          retain: childId => {
            const listed = ctx.sessions.list.getSnapshot().ids.find(id => id === childId)
            if (listed === undefined) throw new Error('the side chat thread is not listed')
            const held = ctx.sessions.retain(listed, { source: 'btwSideChat' })
            return {
              ready: held.ready,
              submit: async question => {
                const session = held.binding.session
                const handle = session.beginSubmission({ mode: 'queue', text: question, attachments: [] })
                const result = await session.prompt([{ type: 'text', text: question }], 'queue', undefined, handle.requestId)
                if (!result.ok) throw new Error(result.error.message)
              },
              release: () => held.release(),
            }
          },
          openPanel: childId => ctx.sidebarRight.openResource(addressOf(childId), { kind: TAB_KIND, preferNewPane: true }),
          archive: async childId => {
            sideChats.delete(childId)
            const listed = ctx.sessions.list.getSnapshot().ids.find(id => id === childId)
            if (listed !== undefined) await ctx.workspaces.archiveSession(listed, { stopActivity: true })
          },
        },
      })
      return actor
    }

    const claimFor = (sessionId: SessionId): CommandClaim => ({
      name: 'btw',
      token: '/btw ',
      hint: t('hint'),
      submit: async args => {
        const question = args.trim()
        if (question === '') return { kind: 'error', text: t('empty') }
        const started = await SideChatModel.started(startBtw(sessionId, question))
        return started.ok ? { kind: 'success' } : { kind: 'error', text: t('failed', { reason: started.reason }) }
      },
    })

    // The palette, the composer chip and the shortcut open one question dialog for a thread; the overlay draws it.
    const askTarget = createSnapshotStore<SessionId | null>(null)
    const listedThread = (threadId: string | undefined): SessionId | undefined => {
      const snapshot = ctx.sessions.list.getSnapshot()
      const sessionId = snapshot.ids.find(id => id === threadId)
      return sessionId === undefined || snapshot.byId[sessionId]?.blank !== false ? undefined : sessionId
    }
    const askAbout = (threadId: string | undefined): boolean => {
      const sessionId = listedThread(threadId)
      if (sessionId === undefined) return false
      askTarget.set(sessionId)
      return true
    }
    const mainViewThread = (): SessionId | undefined => {
      const snapshot = ctx.sessions.list.getSnapshot()
      return mainViewThreadId(snapshot.ids.flatMap(id => snapshot.byId[id] ?? []))
    }

    ctx.effect(
      () =>
        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register(
            { name: 'shell.overlay', id: 'dshfiles-btw-ask', order: 110, locale: BTW_LOCALE_NAMESPACE },
            (props: PropsRuntime<'shell.overlay'>) => {
              const target = useSyncExternalStore(askTarget.subscribe, askTarget.getSnapshot)
              const title = props.useSessions(state => (target === null ? '' : (state.byId[target]?.displayTitle ?? '')))
              if (target === null) return null
              return (
                <PluginQueryProvider>
                  <SideQuestionDialog
                    key={target}
                    threadTitle={title}
                    t={t}
                    onClose={() => askTarget.set(null)}
                    ask={async question => {
                      const started = await SideChatModel.started(startBtw(target, question))
                      if (!started.ok) throw new Error(t('failed', { reason: started.reason }))
                    }}
                  />
                </PluginQueryProvider>
              )
            },
          ),
        ),
      'dshfiles-btw: side question dialog',
    )

    metadata?.plugin?.add(PaletteActions, {
      id: '@dshfiles/btw/ask',
      label: () => t('paletteAsk'),
      aliases: ['btw', 'side question', 'side chat', 'ask about this thread', 'fork'],
      icon: <MessageCircleQuestionIcon className="dshx:size-4" />,
      group: 'action',
      isAvailable: context => context.thread !== null && !context.thread.archived && listedThread(context.thread.id) !== undefined,
      run: context => {
        askAbout(context.thread?.id)
      },
    })

    if (isShortcutCommandId(ASK_SHORTCUT_ID))
      ctx.effect(() => {
        const register = (withDefaults: boolean): (() => void) =>
          ctx.shortcuts.register({
            id: ASK_SHORTCUT_ID,
            label: () => t('paletteAsk'),
            aliases: ['btw', 'side question', 'side chat'],
            defaults: withDefaults
              ? {
                  'desktop:macos': ASK_SHORTCUT,
                  'desktop:windows': ASK_SHORTCUT,
                  'desktop:linux': ASK_SHORTCUT,
                  'web:macos': ASK_SHORTCUT,
                  'web:windows': ASK_SHORTCUT,
                }
              : {},
            regions: ['page', 'editable'],
            modals: [],
            resolve: () => {
              const sessionId = mainViewThread()
              return sessionId === undefined ? { status: 'pass' } : { status: 'handled', run: () => askAbout(sessionId) }
            },
          })
        // Another plugin may already own the default chord; keep the command listed and rebindable, unbound.
        try {
          return register(true)
        } catch (error) {
          console.warn(`dshfiles-btw: ${ASK_SHORTCUT_ID} keeps no default binding`, error)
          try {
            return register(false)
          } catch {
            return () => undefined
          }
        }
      }, 'dshfiles-btw: side question shortcut')

    // The composer owns its bar (polish pass b:r4et): the side-question button sits in its More menu unless the user pins
    // the occasional controls back. An absent owner keeps the button in the bar.
    const bar = metadata?.plugin?.use(ComposerBar)
    const pinnedNow = (): boolean => {
      const live = bar?.get()
      return live?.status === 'active' ? live.value.pinned() : true
    }
    const subscribePinned = (listener: () => void): (() => void) => {
      let inner = (): void => undefined
      const follow = (): void => {
        inner()
        const live = bar?.get()
        inner = live?.status === 'active' ? live.value.subscribe(listener) : () => undefined
      }
      const outer =
        bar?.subscribe(() => {
          follow()
          listener()
        }) ?? (() => undefined)
      follow()
      return () => {
        outer()
        inner()
      }
    }
    metadata?.plugin?.add(ComposerMoreItems, {
      id: '@dshfiles/btw.ask',
      group: 'compose',
      order: 30,
      label: t('composerChip'),
      icon: MessageCircleQuestionIcon,
      keys: ['Mod+Alt+/'],
      available: sessionId => listedThread(sessionId) !== undefined,
      select: sessionId => {
        askAbout(sessionId)
      },
    })

    const ComposerChip = (props: PropsRuntime<'conversation.input.right'>): ReactNode => {
      const available = props.useSessions(state => state.byId[props.sessionId]?.blank === false)
      // The composer's More menu holds the side question while the bar is unpinned; the phone tool follows the bar.
      const pinned = useSyncExternalStore(subscribePinned, pinnedNow, pinnedNow)
      const label = t('composerChip')
      const phoneTool = usePhoneThreadTool({
        id: '@dshfiles/btw/ask',
        label,
        icon: <MessageCircleQuestionIcon />,
        opens: true,
        open: () => askAbout(props.sessionId),
        available: available && pinned,
      })
      if (!available || !pinned) return null
      return (
        <TooltipProvider delayDuration={500}>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={label}
                {...phoneTool.triggerProps}
                className="dshx-root dshx:text-muted-foreground dshx:hover:text-foreground"
                onMouseDown={event => event.preventDefault()}
                onClick={() => askAbout(props.sessionId)}
              >
                <MessageCircleQuestionIcon aria-hidden />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{label}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      )
    }
    // Icon-only and before Prompts (60): it never carries a label, so it adds nothing to the composer's collapse order.
    ctx.effect(
      () =>
        ctx.slots.inject('conversation.input.right', () =>
          ctx.slots.register({ name: 'conversation.input.right', id: 'dshfiles-btw-ask', order: 55 }, ComposerChip),
        ),
      'dshfiles-btw: composer chip',
    )

    // Round 10b: a titled row under a "This thread" heading with its icon, and no row while there is no thread yet.
    const source: InputTriggerSource = createBtwSource({
      label: t('composerChip'),
      description: t('description'),
      section: t('section'),
      icon: BtwMenuIcon,
      available: sessionId => listedThread(sessionId) !== undefined,
      claimFor,
    })
    ctx.effect(() => ctx.inputTriggers.registerSource(source), 'dshfiles-btw: /btw command')

    ctx.effect(
      () =>
        ctx.resources.register({
          protocol: TAB_KIND,
          async *open(address, { signal }) {
            const listed = ctx.sessions.list.getSnapshot().ids.find(id => id === childIdOf(address))
            if (listed === undefined) throw new Error(`btw: no side chat at "${address}"`)
            const reference = ctx.sessions.retain(listed, { source: 'btwSideChat', signal })
            try {
              yield { ok: true, value: { childId: listed, reference } }
              await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
            } finally {
              reference.release()
            }
          },
        }),
      'dshfiles-btw: side chat resources',
    )

    ctx.effect(
      () =>
        ctx.sidebarRightTabs.register({
          id: TAB_ID,
          kind: TAB_KIND,
          patterns: [`${ADDRESS_PREFIX}**`],
          canOpen: address => childIdOf(address) !== undefined,
          title: address => {
            const snapshot = ctx.sessions.list.getSnapshot()
            const childId = snapshot.ids.find(id => id === childIdOf(address))
            return (childId === undefined ? undefined : snapshot.byId[childId]?.displayTitle) ?? 'btw'
          },
        }),
      'dshfiles-btw: side chat tab type',
    )

    ctx.effect(() => {
      if (!hasCloseHandlers(ctx.sidebarRight)) return () => {}
      return ctx.sidebarRight.registerCloseHandler(TAB_KIND, (_sessionId, tab) => {
        const childId = childIdOf(tab.contentId)
        if (childId === undefined) return
        const actor = sideChats.get(childId)
        if (actor !== undefined) return actor.send({ type: 'close' })
        // A side chat from before a reload has no flow left; closing its tab still archives it.
        const listed = ctx.sessions.list.getSnapshot().ids.find(id => id === childId)
        if (listed !== undefined) void ctx.workspaces.archiveSession(listed, { stopActivity: true })
      })
    }, 'dshfiles-btw: archive a side chat when its tab closes')

    ctx.effect(
      () =>
        ctx.slots.inject('sidebar.right.pane.tab', () =>
          ctx.slots.register(
            { name: 'sidebar.right.pane.tab', key: TAB_ID, children: { [CONVERSATION_SLOT]: { kind: 'single', scope: 'session' } } },
            (props: PropsRuntime<'sidebar.right.pane.tab'> & PropsRenderSlots<typeof CONVERSATION_SLOT>) => {
              const { tab } = props.useTabInfo()
              const resource = props.useResource(tab.contentId)
              const actor = sideChats.get(childIdOf(tab.contentId) ?? '')
              return (
                <div className="dshx-root dshx:flex dshx:h-full dshx:min-h-0 dshx:flex-col" data-dshfiles-btw="">
                  <div className="dshx:flex dshx:items-center dshx:gap-3 dshx:border-b dshx:border-border dshx:px-3 dshx:py-1.5 dshx:text-xs dshx:text-muted-foreground">
                    {actor === undefined ? null : <SideChatStatus actor={actor} t={t} />}
                    {resource.value === undefined ? null : <CacheReading reference={resource.value.reference} t={t} />}
                  </div>
                  {/* A flex column, not a block: the embedded Conversation sizes itself as a flex item of its parent. */}
                  <div className="dshx:flex dshx:min-h-0 dshx:flex-1 dshx:flex-col">
                    {resource.value === undefined ? null : (
                      <props.SessionProvider session={resource.value.reference}>{props.renderSlot(CONVERSATION_SLOT, {})}</props.SessionProvider>
                    )}
                  </div>
                </div>
              )
            },
          ),
        ),
      'dshfiles-btw: side chat tab body',
    )
    ctx.effect(
      () => ctx.slots.inject(CONVERSATION_SLOT, () => ctx.slots.register({ name: CONVERSATION_SLOT }, SideChatConversation)),
      'dshfiles-btw: side chat Conversation',
    )
  },
})
