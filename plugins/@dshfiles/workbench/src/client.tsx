import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { defineClient, Command, useRegistry, useSettings } from '@dshfiles/dshx/client'
import type { RightPanelMode } from '@dshfiles/frame-layout/regions'
// Type-only: the frame's right-column seat and the `shell.dock` slot it declares.
import type {} from '@dshfiles/frame-layout/regions'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@dshfiles/plugin-ui/components/ui/dialog'
import { Input } from '@dshfiles/plugin-ui/components/ui/input'
import { DropdownMenuItem, DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuSubContent } from '@dshfiles/plugin-ui/components/ui/dropdown-menu'
import { LayoutGridIcon, MoveIcon, PanelBottomIcon, PanelRightOpenIcon } from '@dshfiles/plugin-ui/icons'
import type { DockviewApi, DockviewDndOverlayEvent, DockviewGroupPanel } from 'dockview-react'
import dockviewSheet from 'virtual:dshfiles-workbench/dockview-css'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import * as Schema from 'effect/Schema'
import { demoPanels } from './demo-panels.js'
import { workbenchRegions, type WorkbenchRegionId } from './dock-regions.js'
import { createLayoutStore, WorkbenchLayout, WORKBENCH_COMPONENT } from './layout-store.js'
import { WORKBENCH_LOCALE_NAMESPACE, workbenchLocale } from './locales.js'
import {
  workbenchPanels,
  NativeAsideOwners,
  WorkbenchMainNavigation,
  panelTabTitle,
  type WORKBENCH_MAIN_PANEL_ID,
  type ThreadFacetObservable,
  type WorkbenchPanelDefinition,
} from './registry.js'
import { PanelTitles } from './panel-titles.js'
import { createDockPaneActions, migrateDockVisibility, rightPaneVisibility } from './right-panel-mode.js'
import { createThreadPaneVisibility, rightPaneOpenThreads } from './thread-pane-visibility.js'
import { createRightPaneContents } from './right-pane-contents.js'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots'
import { createMainPanelSources } from './panel-sources.js'
import { panelMainTarget } from './panel-main-target.js'
import { createTabPanelAdapter } from './tab-panels.js'
import { KeptThreadViews } from './kept-thread-views.js'
import { createSemanticPanelOpener } from './semantic-panel-opener.js'
import { createMainNavigation } from './main-navigation.js'
import { createResettableAsidePlacement, WorkbenchReset } from './reset-layout.js'
import { ConversationPanels } from './conversation-panels.js'
import { semanticLayouts } from './semantic-layouts.js'
import { createWorkbenchThreadPanel, WORKBENCH_CONVERSATION_SLOT, WORKBENCH_THREAD_CHILDREN, WorkbenchThreadConversation } from './thread-panel.js'
import { WorkbenchTabDocking, workbenchTabs } from './tabs.js'
import { canMovePanelToRegion, createNestedSurfaceRegistry, type NestedSurfaceProps } from './nested-surfaces.js'
import { decodeNestedSurfacePath, nestedLayoutStores } from './layout-store.js'
import { sidebarResourcePanels, type SidebarResourcePanel } from '@dshfiles/sidebar-right/resource-panels'
import { OrphanedResourcePanels } from './orphaned-resource-panels.js'
import { createResourcePanelHost } from './resource-panel-host.js'
import { createWorkbenchTerminalSource } from './terminal-source.js'
import { createNativePageAdmission } from './native-page-admission.js'
import { ThreadFacets } from './thread-facets.js'
import { FacetFollowing } from './facet-following.js'
import { threadOnScreen } from './thread-on-screen.js'
import { captureLayoutArrangement, restoreLayoutArrangement } from './layout-arrangements.js'
import { SavedLayouts, savedLayouts, type SavedLayout } from './saved-layouts.js'
import { bottomPanelCommand } from './bottom-panel-shortcut.js'
import { migrateLegacyToggleBinding, threadPanelCommand, THREAD_PANEL_TOGGLE_ID } from './thread-panel-command.js'
import { workbenchSettings } from './settings.js'
import { WorkbenchView, type WorkbenchPanelDrop } from './workbench-view.js'
import { NewViewTabs, type NewViewSelection } from './new-view.js'
import { lastPhoneRightPanel, PhoneRightPaneModel, rememberPhoneRightPanel } from './phone-last-view.js'
import { NewThreadSource } from './new-thread-source.js'
import { TabRows } from './tab-row-visibility.js'
import { MAIN_TABS_ATTRIBUTE, mainTabsHidden } from './header-seat.js'
import { SidebarPreviewMigration } from './sidebar-preview-migration.js'
import { WorkbenchPorts, ShellMerge, SIDEBAR_PANE_ID } from './shell-merge.js'
import { createStoredValue } from '@dshfiles/plugin-ui/hooks/stored-value'
import { PhoneSheet, phoneAwareDockActions, usePhoneSheetOpen, usePhoneWidth } from './phone-sheet.js'

const DROP_DIRECTIONS = { top: 'above', bottom: 'below', left: 'left', right: 'right', center: 'within' } as const satisfies Record<
  NonNullable<WorkbenchPanelDrop['position']>,
  'above' | 'below' | 'left' | 'right' | 'within'
>

// A literal so dshx's slot-occupancy check can read the id; `satisfies` keeps it equal to the exported contract.
const PANEL_ID = 'dshfiles-workbench' satisfies typeof WORKBENCH_MAIN_PANEL_ID
const RIGHT_PANE_ID = '@dshfiles/workbench/side-panel'
const RIGHT_PANE_KIND = 'dshfiles-workbench-side-panel'
const PANEL_ASIDE_EVENT = 'dshfiles:move-panel-aside'
const panelAsideRequestSchema = Schema.Struct({ panelId: Schema.String.check(Schema.isMinLength(1)) })
const SHEET_SELECTOR = 'style[data-dshfiles-workbench-sheet]'

/**
 * Dockview's structural CSS and our token theme, injected on first mount. Kept out of `client.css` so the shared
 * Tailwind sheet keeps the content hash every other plugin emits, and off pages that never open the workbench.
 */
const useDockviewSheet = (): void => {
  useLayoutEffect(() => {
    if (document.querySelector(SHEET_SELECTOR) !== null) return
    const sheet = document.createElement('style')
    sheet.dataset.dshfilesWorkbenchSheet = ''
    sheet.textContent = dockviewSheet
    document.head.appendChild(sheet)
  }, [])
}

export default defineClient({
  name: '@dshfiles/workbench',
  locales: [workbenchLocale],
  inject: ['slots', 'layout', 'sidebarRightTabs', 'sidebarRight', 'shortcuts', 'sessions', 'mainSurface', 'rightPanel', 'frameBottom'],
  setup(ctx, decorate, metadata) {
    const translate = ctx.locale.bind(WORKBENCH_LOCALE_NAMESPACE)
    const registry = workbenchPanels()
    const terminalSource = createWorkbenchTerminalSource(sidebarResourcePanels(), registry)
    ctx.effect(() => {
      const unregister = registry.register(terminalSource.definition)
      return () => {
        terminalSource.clear()
        unregister()
      }
    }, 'workbench: native terminal launcher')
    const facetAdmission = createNativePageAdmission(sidebarResourcePanels(), registry)
    const facetThread = threadOnScreen({ mounted: ctx.sidebarRight.mounted, sessionDrafts: () => ctx.get('sessionDrafts') })
    const openThreadTabs: ThreadFacetObservable<readonly string[] | undefined> = {
      subscribe: listener => {
        const offTabs = workbenchTabs().subscribe(listener)
        const offMode = ctx.get('mainSurface')?.subscribe(listener)
        return () => {
          offTabs()
          offMode?.()
        }
      },
      getSnapshot: () => {
        const tabs = workbenchTabs().getSnapshot()
        if (ctx.get('mainSurface')?.mode() !== 'workbench' || !tabs.enabled) return undefined
        return tabs.tabs.flatMap(tab => (tab.target.kind === 'thread' ? [tab.target.sessionId] : []))
      },
    }
    const threadFacets = ThreadFacets.create({
      guide: { subscribe: listener => ctx.sidebarRightTabs.subscribe(listener), getSnapshot: () => ctx.sidebarRightTabs.guide() },
      onScreen: ThreadFacets.threadOnScreen({ mounted: facetThread, open: openThreadTabs }),
      registry,
      admission: facetAdmission,
    })
    ctx.effect(() => {
      const stop = threadFacets.start()
      return () => {
        facetAdmission.clear()
        stop()
      }
    }, 'workbench: thread facet launchers')
    const nativeAside = createResettableAsidePlacement<DockviewApi>((api, panelId) => {
      const definition = registry.get(panelId)
      if (definition !== undefined) WorkbenchLayout.openPanel(api, definition)
    })
    ctx.effect(() => () => nativeAside.dispose(), 'workbench: native aside placement lifetime')
    const ThreadPanel = createWorkbenchThreadPanel(ctx.sessions)
    const store = createLayoutStore()
    const sideStore = createLayoutStore({ surface: 'side-panel' })
    const dockStore = createLayoutStore({ surface: 'dock' })
    const bottomStore = createLayoutStore({ surface: 'bottom' })
    const leftStore = createLayoutStore({ surface: 'left' })
    const sidebarPreviewMigration = SidebarPreviewMigration.create()
    // One sidebar layout (b:952m): this browser applied the sidebar's merge request once.
    const shellMergeDone = createStoredValue({ key: 'dshfiles.workbench.shell-merge.v1', schema: Schema.Boolean, fallback: false })
    let syncMainTabs: (() => void) | undefined
    let resettingLayout = false
    // On a phone the same controls open the thread panel sheet instead of the remembered desktop right pane.
    // The pane's open state follows the thread on screen (rightPaneScope), like VS Code's secondary side bar per editor.
    const paneVisibility = createThreadPaneVisibility({ thread: ctx.sidebarRight.mounted, openThreads: rightPaneOpenThreads, window: rightPaneVisibility })
    const dockActions = phoneAwareDockActions(createDockPaneActions(paneVisibility, createRightPaneContents(registry)))
    ctx.effect(() => {
      // Legacy settings are decode-only compatibility data, never renderer choices.
      ctx.get('mainSurface')?.setMode('workbench')
      const disposeDock = ctx.get('rightPanel')?.registerDock?.(dockActions)
      return () => {
        disposeDock?.()
        ctx.get('mainSurface')?.setMode('native')
      }
    }, 'workbench: unified pane ownership')

    // The slot ledger erases the brand; an id is a MainPanelId exactly when `main` registers it.
    const isMainPanelId = (id: string): id is MainPanelId => ctx.slots.entriesOfSlot('main').some(entry => entry.options.key === id)

    // Settings are only readable from components, so the views that show panels hold the developer fixtures while the flag is on.
    const demos = demoPanels(translate)
    let demoHolders = 0
    let releaseDemos: (() => void) | undefined
    const useDemoPanels = (): void => {
      const enabled = useSettings(workbenchSettings).value?.demoPanels === true
      useEffect(() => {
        if (!enabled) return
        demoHolders += 1
        if (demoHolders === 1) {
          const disposers = demos.map(panel => registry.register(panel))
          releaseDemos = () => disposers.forEach(dispose => dispose())
        }
        return () => {
          demoHolders -= 1
          if (demoHolders > 0) return
          releaseDemos?.()
          releaseDemos = undefined
        }
      }, [enabled])
    }
    ctx.effect(() => () => releaseDemos?.(), 'workbench: developer panels')
    ctx.effect(() => () => document.querySelector(SHEET_SELECTOR)?.remove(), 'workbench: dockview sheet')
    ctx.effect(
      () =>
        registry.subscribe(() => {
          // Subscribed before the view mounts, so this sees a request first and brings the workbench to front. While
          // the dock owns the right column the dock's own view takes the request instead, and the main view stays put.
          if (
            registry.hasOpenRequests() &&
            ctx.get('mainSurface')?.mode() !== 'workbench' &&
            isMainPanelId(PANEL_ID) &&
            ctx.get('rightPanel')?.mode() !== 'dock'
          )
            ctx.layout.selectPanel(PANEL_ID)
        }),
      'workbench: open requests',
    )

    ctx.slots.inject('main', () =>
      ctx.slots.register(
        { name: 'main', key: PANEL_ID, locale: WORKBENCH_LOCALE_NAMESPACE },
        decorate(props => {
          useDockviewSheet()
          useDemoPanels()
          return (
            <WorkbenchView
              registry={registry}
              onResetLayout={resetLayout}
              store={store}
              region="main"
              t={props.t}
              onOpenPanel={openIn('main')}
              onDropPanel={handleDrop('main')}
              acceptDroppedPanel={acceptsForeignPanel}
              onApi={api => drainPendingOpen('main', api)}
              onManageLayouts={() => showLayouts?.()}
              headerActions={context => <MoveMenu from="main" {...context} />}
            />
          )
        }),
      ),
    )

    ctx.slots.inject(WORKBENCH_CONVERSATION_SLOT, () => ctx.slots.register({ name: WORKBENCH_CONVERSATION_SLOT }, WorkbenchThreadConversation))

    // The frame is the main-slot declarer. Its occupant receives a render capability,
    // never a private component or a second copy of the slot registry.
    ctx.slots.inject('shell.main', () =>
      ctx.slots.register(
        { name: 'shell.main', locale: WORKBENCH_LOCALE_NAMESPACE, children: WORKBENCH_THREAD_CHILDREN },
        decorate(props => {
          useDockviewSheet()
          useDemoPanels()
          const { renderMain, renderSlot: renderConversationSlot, SessionProvider } = props
          const [ready, setReady] = useState(false)
          const sources = useMemo(() => createMainPanelSources(registry), [])
          const providedTitles = useRegistry(PanelTitles)
          const renderMainRef = useRef(props.renderMain)
          renderMainRef.current = props.renderMain
          useEffect(() => () => sources.dispose(), [sources])
          const version = useSyncExternalStore(
            listener => {
              const off = [ctx.slots.subscribe('main', listener), ctx.slots.subscribe('sidebar.panellist', listener), ctx.locale.subscribe(listener)]
              return () => off.forEach(dispose => dispose())
            },
            () => `${ctx.slots.getVersion('main')}:${ctx.slots.getVersion('sidebar.panellist')}:${ctx.locale.getLocale().revision}`,
          )
          useLayoutEffect(() => {
            const mainEntries = ctx.slots.entriesOfSlot('main')
            const navigation = ctx.slots.entriesOfSlot('sidebar.panellist')
            sources.sync(
              mainEntries.flatMap(entry => {
                const key = entry.options.key
                if (key === undefined) return []
                const nav = navigation.find(candidate => candidate.options.id === key)
                const discoveryTitle = providedTitles.findLast(title => title.panelId === key)?.discoveryTitle
                const title =
                  panelTabTitle(key, resolveSlotLabel((nav ?? entry).options.label), providedTitles) ?? key.replace(/^dshfiles-/u, '').replaceAll('-', ' ')
                const hiddenFromAdd = nav === undefined
                return [discoveryTitle === undefined ? { key, title, hiddenFromAdd } : { key, title, discoveryTitle, hiddenFromAdd }]
              }),
              props.renderMain,
            )
            setReady(true)
          }, [version, props.renderMain, sources, providedTitles])
          useLayoutEffect(() => {
            const component: WorkbenchPanelDefinition['component'] = panel => {
              const tabs = useSyncExternalStore(workbenchTabs().subscribe, workbenchTabs().getSnapshot)
              const blank = ConversationPanels.blank(tabs)
              // Legacy global-following aliases must never mount a second input
              // for a Session already owned by a fixed semantic conversation tab.
              if (tabs.enabled && (panel.panelId !== 'conversation' || !blank)) return null
              return renderMainRef.current('conversation')
            }
            const releases = [
              registry.register({ id: 'conversation', title: 'New thread', hiddenFromAdd: true, component }),
              registry.register({ id: 'current-conversation', title: 'Conversation', hiddenFromAdd: true, component }),
            ]
            return () => releases.forEach(release => release())
          }, [])
          const syncTabs = useRef<() => void>(() => undefined)
          const keptThreads = useMemo(() => new KeptThreadViews(), [])
          useEffect(() => {
            const adapter = createTabPanelAdapter({
              registry,
              thread: sessionId => () => (
                <keptThreads.Outlet
                  sessionId={sessionId}
                  render={() => (
                    <ThreadPanel
                      sessionId={sessionId}
                      SessionProvider={SessionProvider}
                      renderConversation={() => renderConversationSlot(WORKBENCH_CONVERSATION_SLOT, {})}
                    />
                  )}
                />
              ),
              panel: (panelId, scope) => {
                const contributor = registry.list().find(panel => panel.mainPanelId === panelId && !panel.hiddenFromAdd)
                if (scope !== undefined && contributor?.scopedComponent !== undefined) {
                  const Panel = contributor.scopedComponent
                  return panelProps => <Panel {...panelProps} scope={scope} />
                }
                if (scope === undefined && contributor !== undefined) {
                  const Panel = contributor.component
                  return panelProps => <Panel {...panelProps} />
                }
                if (scope !== undefined)
                  return () => (
                    <p className="dshx-root dshx:p-4 dshx:text-sm dshx:text-muted-foreground">
                      This panel owner does not provide an independent renderer for this scope. Open its original main view instead.
                    </p>
                  )
                return () => renderMain(panelId)
              },
              surfaces: () => regions.entries().map(([, api]) => api),
              open: id => {
                if (!newThreadSource.admit(id)) semanticPanelOpener.place(id)
              },
              scopeLayouts: { capture: captureLayout, restore: applyLayout },
            })
            const sync = (): void => {
              if (resettingLayout) return
              adapter.sync()
              const snapshot = workbenchTabs().getSnapshot()
              const blank = ConversationPanels.blank(snapshot)
              ConversationPanels.reconcile({
                snapshot,
                blank: blank && ctx.layout.panelInfo.getSnapshot().activePanelId === null,
                surfaces: regions.entries().map(([, api]) => api),
                openBlank: () => openInRegion('main', 'conversation'),
              })
              if (!snapshot.enabled && registry.get('conversation') !== undefined && !regions.holds('conversation'))
                openInRegion(savedRegionOf('conversation') ?? 'main', 'conversation')
            }
            syncTabs.current = sync
            syncMainTabs = sync
            const unsubscribe = workbenchTabs().subscribe(sync)
            sync()
            return () => {
              unsubscribe()
              if (syncMainTabs === sync) syncMainTabs = undefined
              adapter.dispose()
              keptThreads.dropReleased()
            }
          }, [renderMain, renderConversationSlot, SessionProvider, keptThreads])
          useEffect(() => {
            const follow = (requested?: string | null): void => {
              const id = requested === undefined ? ctx.layout.panelInfo.getSnapshot().activePanelId : requested
              if (id === PANEL_ID) return
              const tabs = workbenchTabs().getSnapshot()
              if (tabs.enabled) {
                if (id === null && ConversationPanels.blank(tabs)) {
                  openInRegion('main', 'conversation')
                  return
                }
                const tab =
                  tabs.tabs.find(candidate => candidate.target.kind === 'panel' && candidate.target.panelId === id && candidate.id === tabs.activeTabId) ??
                  tabs.tabs.find(candidate => candidate.target.kind === 'panel' && candidate.target.panelId === id)
                const definition = tab === undefined ? undefined : registry.list().find(panel => panel.tabId === tab.id)
                if (definition !== undefined) for (const [, api] of regions.entries()) api.getPanel(definition.id)?.api.setActive()
                return
              }
              const definition = registry.list().find(panel => panel.mainPanelId === id || (id === null && panel.id === 'conversation'))
              if (definition !== undefined) {
                const owner = regions.entries().find(([, api]) => api.getPanel(definition.id) !== undefined)
                openInRegion(owner?.[0] ?? 'main', definition.id)
              }
            }
            // Restore the saved surface's active panel before accepting new navigation.
            // The native blank key at boot is not a user request to replace that selection.
            if (store.get() === null) follow()
            const seat = ctx.get('mainSurface')
            return seat?.subscribePanelRequests?.(follow) ?? ctx.layout.panelInfo.subscribe(() => follow())
          }, [])
          if (!ready) return null
          return (
            <>
              <keptThreads.Host />
              <WorkbenchView
                registry={registry}
                onResetLayout={resetLayout}
                store={store}
                region="main"
                defaultLayout="conversation"
                t={props.t}
                onOpenPanel={openIn('main')}
                onDropPanel={handleDrop('main')}
                acceptDroppedPanel={acceptsForeignPanel}
                onApi={api => {
                  drainPendingOpen('main', api)
                  syncTabs.current()
                }}
                onAddSurface={() => addNestedSurface('main')}
                onManageLayouts={() => showLayouts?.()}
                headerActions={context => (
                  <>
                    <ToggleRightPanel />
                    <ToggleBottomPanel />
                    <MoveMenu from="main" {...context} />
                  </>
                )}
              />
            </>
          )
        }),
      ),
    )

    ctx.effect(
      () =>
        ctx.sidebarRightTabs.register({
          id: RIGHT_PANE_ID,
          kind: RIGHT_PANE_KIND,
          keepMounted: true,
          title: () => translate('title'),
          guide: [
            {
              id: 'workbench',
              order: 46,
              title: () => translate('title'),
              description: () => translate('sidePanelGuide'),
              icon: (props: { readonly size?: number | undefined }) => <LayoutGridIcon aria-hidden size={props.size ?? 18} />,
            },
          ],
        }),
      'workbench: right pane tab type',
    )
    // The workbench has a main page and a per-thread side-panel tab. Moving between them is this plugin's business, so
    // it answers the strip's request and offers the reverse row on its own side-panel tab.
    ctx.effect(() => {
      const onMovePanelAside = (event: Event): void => {
        if (!(event instanceof CustomEvent) || event.defaultPrevented) return
        const request = Schema.decodeUnknownResult(panelAsideRequestSchema, { onExcessProperty: 'error' })(event.detail)
        const sessionId = ctx.sidebarRight.mounted.getSnapshot()
        if (request._tag !== 'Success' || sessionId === undefined) return
        const native = NativeAsideOwners.request(request.success.panelId)
        if (native !== 'unowned') {
          if (native === 'accepted') event.preventDefault()
          return
        }
        const definition = registry.list().find(panel => panel.id === request.success.panelId || panel.mainPanelId === request.success.panelId)
        if (request.success.panelId !== PANEL_ID && definition === undefined) return
        event.preventDefault()
        ctx.sidebarRight.openTab(RIGHT_PANE_KIND, { revealIfOpened: true })
        // The native pane is Session-scoped, not shell.dock. A generic registry request would select main first.
        if (definition !== undefined) nativeAside.request(sessionId, definition.id)
      }
      window.addEventListener(PANEL_ASIDE_EVENT, onMovePanelAside)
      return () => window.removeEventListener(PANEL_ASIDE_EVENT, onMovePanelAside)
    }, 'workbench: move the panel into the side panel')
    ctx.effect(
      () =>
        ctx.slots.inject('sidebar.right.tab.menu.item', () =>
          ctx.slots.register(
            { name: 'sidebar.right.tab.menu.item', id: 'workbench-move-to-main', order: 10 },
            (props: PropsRuntime<'sidebar.right.tab.menu.item'>) => {
              if (props.tab.kind !== RIGHT_PANE_KIND) return null
              return (
                <button
                  type="button"
                  role="menuitem"
                  className="dshx:flex dshx:w-full dshx:cursor-pointer dshx:items-center dshx:rounded-(--dsw-radius-md) dshx:border-none dshx:bg-transparent dshx:px-[7px] dshx:py-1 dshx:text-left dshx:text-xs dshx:text-(--dsw-alias-label-primary) dshx:hover:bg-(--dsw-alias-interactive-bg-hover)"
                  onClick={() => {
                    props.dismiss()
                    if (ctx.sidebarRight.mounted.getSnapshot() !== undefined) ctx.sidebarRight.close(props.tab.id)
                    if (isMainPanelId(PANEL_ID)) ctx.layout.selectPanel(PANEL_ID)
                  }}
                >
                  {translate('moveToMainView')}
                </button>
              )
            },
          ),
        ),
      'workbench: move the side-panel workbench to the main view',
    )
    // Every region keeps its own Dockview instance, so moving a panel between
    // them is this plugin's business: a panel lives in exactly one region, and
    // adopting it somewhere else drops the copy the source held. A drag inside
    // one instance is Dockview's own business; a drag onto another arrives as a
    // foreign PanelTransfer, which the target accepts here and then adopts.
    const regions = workbenchRegions()
    /** A panel asked for a region that is not mounted yet, consumed when its surface reports ready. */
    const pendingOpen = new Map<WorkbenchRegionId, Set<string>>()

    const closeElsewhere = (region: WorkbenchRegionId, panelId: string): void => {
      for (const [id, api] of regions.entries()) {
        if (id !== region) api.getPanel(panelId)?.api.close()
      }
    }

    /** Preserve the source renderer identity when moving a chooser or a repeatable view. */
    const panelPlacement = (panelId: string) => {
      const existing = regions
        .entries()
        .map(([, api]) => api.toJSON().panels[panelId])
        .find(panel => panel !== undefined)
      const definition = registry.get(NewViewTabs.sourceId(existing?.params, panelId))
      if (definition === undefined && !NewViewTabs.isChooser(panelId)) return undefined
      return {
        id: panelId,
        component: WORKBENCH_COMPONENT,
        title: existing?.title ?? definition?.title ?? 'New tab',
        params: existing?.params ?? {},
      }
    }

    const adoptPanel = (input: {
      readonly region: WorkbenchRegionId
      readonly api: DockviewApi
      readonly panelId: string
      readonly position?: { readonly referenceGroup: DockviewGroupPanel; readonly direction: 'within' | 'left' | 'right' | 'above' | 'below' }
    }): void => {
      const placement = panelPlacement(input.panelId)
      if (placement === undefined || !canMovePanelToRegion(input.panelId, input.region)) return
      const existing = input.api.getPanel(input.panelId)
      if (existing === undefined) {
        input.api.addPanel(input.position === undefined ? placement : { ...placement, position: input.position })
      } else existing.api.setActive()
      // A panel lives in exactly one region: the source's copy goes whether this
      // region had to add the panel or already showed it.
      closeElsewhere(input.region, input.panelId)
    }

    const handleDrop =
      (region: WorkbenchRegionId) =>
      (drop: WorkbenchPanelDrop): void => {
        const direction = drop.position === undefined ? 'within' : DROP_DIRECTIONS[drop.position]
        const position = drop.group === undefined ? undefined : { referenceGroup: drop.group, direction }
        adoptPanel(position === undefined ? { region, api: drop.api, panelId: drop.panelId } : { region, api: drop.api, panelId: drop.panelId, position })
      }

    const acceptsForeignPanel = (event: DockviewDndOverlayEvent): void => {
      const panelId = event.getData()?.panelId
      if (panelId !== undefined && panelId !== null && regions.holds(panelId)) event.accept()
    }

    const moveToMainView = (api: DockviewApi, panelId: string): void => {
      const target = panelMainTarget({ panel: api.getPanel(panelId), registry })
      if (target === undefined || !isMainPanelId(target)) return
      api.getPanel(panelId)?.api.close()
      ctx.layout.selectPanel(target)
    }

    const savedRegionOf = (panelId: string): WorkbenchRegionId | undefined => {
      if (store.get()?.panels[panelId] !== undefined) return 'main'
      if (dockStore.get()?.panels[panelId] !== undefined) return 'right'
      if (bottomStore.get()?.panels[panelId] !== undefined) return 'bottom'
      if (leftStore.get()?.panels[panelId] !== undefined) return 'left'
      for (const [path, saved] of Object.entries(nestedLayoutStores.capture())) if (saved?.panels[panelId] !== undefined) return decodeNestedSurfacePath(path)
      return undefined
    }
    const seatSidebarPreview = (api: DockviewApi): void => {
      const preview = registry.get(SidebarPreviewMigration.panelId)
      if (preview === undefined) return
      sidebarPreviewMigration.seat({
        // The merged default (b:952m) is the old Fixed column, whose status strip already carries the previews.
        alreadyPlaced: () => regions.holds(preview.id) || savedRegionOf(preview.id) !== undefined || api.getPanel(SIDEBAR_PANE_ID) !== undefined,
        place: () => {
          const active = api.activePanel
          // API insertion order is not visual order (Navigation was inserted
          // above Threads). Seat the former footer below the lowest docked group.
          const reference =
            api.groups
              .filter(group => group.api.location.type === 'grid')
              .reduce<DockviewGroupPanel | undefined>((bottom, candidate) => {
                if (bottom === undefined) return candidate
                return candidate.element.getBoundingClientRect().bottom > bottom.element.getBoundingClientRect().bottom ? candidate : bottom
              }, undefined) ?? api.addGroup()
          api.addPanel({
            id: preview.id,
            component: WORKBENCH_COMPONENT,
            title: preview.title,
            position: { referenceGroup: reference, direction: 'below' },
            initialHeight: 76,
            minimumHeight: 32,
          })
          active?.api.setActive()
          leftStore.set(api.toJSON())
        },
      })
    }
    const drainPendingOpen = (region: WorkbenchRegionId, api: DockviewApi): void => {
      const panelIds = pendingOpen.get(region)
      if (panelIds === undefined) return
      pendingOpen.delete(region)
      for (const panelId of panelIds) adoptPanel({ region, api, panelId })
    }

    /**
     * Show a panel in `region`, switching the region's surface on when it is not
     * mounted yet: the row or the dock column opens, and its surface takes the
     * pending panel as soon as it reports ready.
     */
    const openInRegion = (region: WorkbenchRegionId, panelId: string, reveal = true): void => {
      const placement = panelPlacement(panelId)
      if (placement === undefined || !canMovePanelToRegion(panelId, region)) return
      const api = regions.get(region)
      if (api === undefined) {
        const queued = pendingOpen.get(region) ?? new Set<string>()
        queued.add(panelId)
        pendingOpen.set(region, queued)
        if (reveal && region === 'bottom') switchBottomPanel?.(true)
        else if (reveal && region === 'right') switchRightPanel('dock')
        return
      }
      adoptPanel({ region, api, panelId })
    }

    ctx.effect(
      () =>
        WorkbenchTabDocking.register(tabId => {
          if (ctx.get('mainSurface')?.mode() !== 'workbench') return undefined
          const snapshot = workbenchTabs().getSnapshot()
          if (!snapshot.enabled || !snapshot.tabs.some(tab => tab.id === tabId && tab.kind !== 'start')) return false
          const definition = registry.list().find(panel => panel.tabId === tabId)
          if (definition === undefined) return false
          // Region adoption moves only presentation; the semantic actor keeps the same
          // tab, pin, preview, unread state and Session identity. A not-yet-mounted right
          // dock queues admission while the source stays live until the dock is ready.
          dockActions.open()
          openInRegion('right', definition.id)
          return true
        }),
      'workbench: semantic tab move-aside admission',
    )

    const newThreadSource = NewThreadSource.create((api, panelId, selection) => {
      const region = regions.entries().find(([, candidate]) => candidate === api)?.[0]
      if (region === undefined) return
      const group = selection.group !== undefined && api.groups.includes(selection.group) ? selection.group : undefined
      adoptPanel(group === undefined ? { region, api, panelId } : { region, api, panelId, position: { referenceGroup: group, direction: 'within' } })
      if (selection.replacePanelId !== undefined) registry.get(selection.replacePanelId)?.beforeClose?.()
      NewViewTabs.completeSelection(api, panelId, selection)
    })
    ctx.effect(() => {
      let unregister: (() => void) | undefined
      const offerWhileTabsEnabled = (): void => {
        const enabled = workbenchTabs().getSnapshot().enabled
        if (enabled && unregister === undefined) unregister = registry.register(newThreadSource.definition)
        if (enabled || unregister === undefined) return
        unregister()
        unregister = undefined
      }
      const unsubscribe = workbenchTabs().subscribe(offerWhileTabsEnabled)
      offerWhileTabsEnabled()
      return () => {
        unsubscribe()
        unregister?.()
        newThreadSource.clear()
      }
    }, 'dshfiles-workbench: New thread launcher')

    const newSemanticPanelOpener = () =>
      createSemanticPanelOpener({
        tabs: workbenchTabs,
        registered: (id: string) => registry.get(id) !== undefined,
        savedRegionOf,
        openInRegion,
      })
    let semanticPanelOpener = newSemanticPanelOpener()
    ctx.effect(() => {
      const navigation = createMainNavigation({
        isWorkbench: () => ctx.get('mainSurface')?.mode() === 'workbench',
        definition: id => registry.list().find(panel => panel.mainPanelId === id && !panel.hiddenFromAdd),
        definitionForTab: id => registry.list().find(panel => panel.tabId === id),
        tabs: workbenchTabs,
        subscribeRegistry: registry.subscribe,
        requestSemantic: (id, title) => semanticPanelOpener.request('main', id, title),
        reveal: id => {
          const owner = regions.entries().find(([, api]) => api.getPanel(id) !== undefined)
          openInRegion(owner?.[0] ?? 'main', id)
        },
      })
      const unregister = WorkbenchMainNavigation.register(navigation.open)
      return () => {
        unregister()
        navigation.dispose()
      }
    }, 'workbench: targeted main navigation')

    let revealLeftPanel: (() => void) | undefined
    const movePanelTo = (from: WorkbenchRegionId, api: DockviewApi, to: WorkbenchRegionId, panelId: string): void => {
      if (to === 'left') revealLeftPanel?.()
      if (to === 'right') dockActions.open()
      if (to === 'main' && ctx.get('mainSurface')?.mode() !== 'workbench') {
        moveToMainView(api, panelId)
        return
      }
      // Destination admission transfers source params and only then removes the old presentation.
      openInRegion(to, panelId)
    }

    /** Native resource records the Workbench presents, by panel id; the resource effect below owns their lifetime. */
    const resourceRegistrations = new Map<string, { dispose: () => void; revision: number; record: SidebarResourcePanel }>()
    /** An open facet page whose thread tab closed reads as no thread, by the same rule as Choose a view. */
    const FacetAwareResourcePanel = createResourcePanelHost({
      subscribe: openThreadTabs.subscribe,
      shows: panelId => {
        const record = resourceRegistrations.get(panelId)?.record
        if (record === undefined || !threadFacets.follows(record)) return true
        return ThreadFacets.hasOpenTab(record.sessionId, openThreadTabs.getSnapshot())
      },
    })
    /**
     * A facet the on-screen thread already shows (one page per kind) moves into the chooser's group instead of opening
     * a second copy; the native owner would only reveal its existing page and leave the chooser in place.
     */
    const revealFacetPage = (definition: WorkbenchPanelDefinition, api: DockviewApi, target: NewViewSelection = {}): boolean => {
      const kind = definition.threadFacet?.kind
      const onScreen = facetThread.getSnapshot()
      if (kind === undefined || onScreen === undefined) return false
      const page = [...resourceRegistrations.values()].find(
        entry => entry.record.kind === kind && entry.record.sessionId === onScreen && threadFacets.follows(entry.record),
      )
      const region = regions.entries().find(([, candidate]) => candidate === api)?.[0]
      if (page === undefined || region === undefined) return false
      // A page still queued for a pane that has not mounted (a closed right pane) is seated here instead.
      for (const queued of pendingOpen.values()) queued.delete(page.record.id)
      const group = target.group !== undefined && api.groups.includes(target.group) ? target.group : undefined
      adoptPanel(
        group === undefined
          ? { region, api, panelId: page.record.id }
          : { region, api, panelId: page.record.id, position: { referenceGroup: group, direction: 'within' } },
      )
      return NewViewTabs.completeSelection(api, page.record.id, target)
    }

    /**
     * Fixed layout (productivity pass Q5, E6): the main region's tab rows are hidden, so a thread facet picked from its
     * chooser (the New tab key, ⌘K) would become an unreachable centre tab over the thread. It opens in the thread panel
     * instead, where facets live, and the chooser it was picked from closes. Free docking keeps the pick in place (D6).
     */
    const openFacetInThreadPanel = (
      definition: WorkbenchPanelDefinition,
      api: DockviewApi,
      target?: { readonly group?: DockviewGroupPanel; readonly replacePanelId?: string },
    ): boolean => {
      const facet = definition.threadFacet
      if (facet === undefined || !mainTabsHidden()) return false
      if (facet.onScreen?.getSnapshot() === undefined) return false
      try {
        ctx.sidebarRight.openTab(facet.kind, { revealIfOpened: true })
      } catch {
        return false
      }
      if (target?.replacePanelId !== undefined) api.getPanel(target.replacePanelId)?.api.close()
      return true
    }

    /** Where an "Add panel" goes: the definition moves here if another region shows it. */
    const openIn =
      (region: WorkbenchRegionId) =>
      (definition: WorkbenchPanelDefinition, api: DockviewApi, target?: { readonly group?: DockviewGroupPanel; readonly replacePanelId?: string }): void => {
        if (terminalSource.open(definition, api, target)) return
        if (region === 'main' && openFacetInThreadPanel(definition, api, target)) return
        if (revealFacetPage(definition, api, target)) return
        if (threadFacets.open(definition, api, target)) return
        if (newThreadSource.open(definition, api, target)) return
        if (
          target === undefined &&
          definition.mainPanelId !== undefined &&
          ctx.get('mainSurface')?.mode() === 'workbench' &&
          workbenchTabs().getSnapshot().enabled
        ) {
          semanticPanelOpener.request(region, definition.mainPanelId, definition.title)
          return
        }
        if (!canMovePanelToRegion(definition.id, region)) return
        closeElsewhere(region, definition.id)
        WorkbenchLayout.openPanel(api, definition)
      }

    const NestedSurface = (props: NestedSurfaceProps): JSX.Element => (
      <WorkbenchView
        {...props}
        registry={registry}
        onResetLayout={resetLayout}
        t={translate}
        defaultLayout="empty"
        onOpenPanel={openIn(props.region)}
        onDropPanel={handleDrop(props.region)}
        acceptPanel={id => canMovePanelToRegion(id, props.region)}
        acceptDroppedPanel={event => {
          const id = event.getData()?.panelId
          if (id && canMovePanelToRegion(id, props.region)) acceptsForeignPanel(event)
        }}
        onApi={api => drainPendingOpen(props.region, api)}
        onAddSurface={() => addNestedSurface(props.region)}
      />
    )
    const nestedSurfaces = createNestedSurfaceRegistry(registry, NestedSurface)
    const addNestedSurface = (parent: WorkbenchRegionId): void => {
      const definition = nestedSurfaces.add(parent, 'Nested surface')
      openInRegion(parent, definition.id)
    }
    ctx.effect(() => {
      nestedSurfaces.restore()
      return () => nestedSurfaces.dispose()
    }, 'workbench: nested surface identities')
    ctx.effect(() => {
      const resources = sidebarResourcePanels()
      const placedIn = (id: string) => regions.entries().find(([, api]) => api.getPanel(id) !== undefined)
      /** Where each facet kind was last shown: a page that arrives after its predecessor left lands there, not in a hidden right pane. */
      const facetHome = new Map<string, WorkbenchRegionId>()
      const release = (id: string): void => {
        const registration = resourceRegistrations.get(id)
        const region = placedIn(id)?.[0]
        if (registration !== undefined && region !== undefined && threadFacets.follows(registration.record)) facetHome.set(registration.record.kind, region)
        for (const [, api] of regions.entries()) api.getPanel(id)?.api.close()
        registration?.dispose()
        resourceRegistrations.delete(id)
      }
      /**
       * A thread facet follows the on-screen thread: the new thread's page takes the place of the previous thread's
       * page of the same kind (same pane, same tab position), so switching threads re-binds an open Cost, Jobs or
       * Changes facet instead of closing it (and the right pane with it). The previous thread keeps its native record.
       */
      const takeFacetPlace = (resource: SidebarResourcePanel): boolean => {
        if (!threadFacets.follows(resource) || resource.sessionId !== facetThread.getSnapshot()) return false
        for (const [id, registration] of resourceRegistrations) {
          if (id === resource.id || registration.record.kind !== resource.kind || registration.record.sessionId === resource.sessionId) continue
          const placed = placedIn(id)
          const previous = placed?.[1].getPanel(id)
          if (placed === undefined || previous === undefined) continue
          const [region, api] = placed
          if (api.getPanel(resource.id) === undefined)
            api.addPanel({
              id: resource.id,
              component: WORKBENCH_COMPONENT,
              title: resource.title,
              position: { referencePanel: previous, direction: 'within' },
              // Shown only where the previous thread's page was the visible tab of its group.
              inactive: !previous.api.isVisible,
            })
          previous.api.close()
          if (!resources.list().some(entry => entry.id === id)) {
            resourceRegistrations.get(id)?.dispose()
            resourceRegistrations.delete(id)
          }
          following.forget(id)
          facetHome.set(resource.kind, region)
          closeElsewhere(region, resource.id)
          return true
        }
        return false
      }
      /**
       * A saved layout can restore the page of a thread whose record is gone: nothing registers it, so it would stay
       * an unavailable tab beside the on-screen thread's page of the same name. The arriving page takes its place; a
       * page the layout already placed just loses the unavailable twin.
       */
      const takeOrphanPlace = (resource: SidebarResourcePanel): boolean => {
        if (!threadFacets.follows(resource) || resource.sessionId !== facetThread.getSnapshot()) return false
        const listed = resources.list()
        for (const [region, api] of regions.entries()) {
          const orphanId = OrphanedResourcePanels.replacedBy(
            resource,
            api.panels.map(panel => ({ id: panel.id, title: panel.title })),
            { registered: id => registry.get(id) !== undefined, listed: id => listed.some(entry => entry.id === id) },
          )
          const orphan = orphanId === undefined ? undefined : api.getPanel(orphanId)
          if (orphan === undefined) continue
          if (placedIn(resource.id) === undefined) {
            api.addPanel({
              id: resource.id,
              component: WORKBENCH_COMPONENT,
              title: resource.title,
              position: { referencePanel: orphan, direction: 'within' },
              inactive: !orphan.api.isVisible,
            })
            facetHome.set(resource.kind, region)
          } else if (orphan.api.isVisible) api.getPanel(resource.id)?.api.setActive()
          orphan.api.close()
          return true
        }
        return false
      }
      /**
       * Pages of a thread that left the screen, kept in place until the on-screen thread's page of the same kind
       * replaces them; one page state per id, asked once per thread.
       */
      const following = new FacetFollowing({
        onScreen: () => facetThread.getSnapshot(),
        threadOf: id => resourceRegistrations.get(id)?.record.sessionId,
        kindOf: id => resourceRegistrations.get(id)?.record.kind,
        follows: id => {
          const record = resourceRegistrations.get(id)?.record
          return record !== undefined && threadFacets.follows(record)
        },
        placed: id => placedIn(id) !== undefined,
        listed: id => resources.list().some(entry => entry.id === id),
        openPage: kind => resources.openPage?.(kind, () => undefined) ?? false,
        release,
      })
      const sync = (): void => {
        const entries = resources.list()
        const workbench = ctx.get('mainSurface')?.mode() === 'workbench'
        for (const id of resourceRegistrations.keys()) {
          if (!workbench || entries.some(entry => entry.id === id)) continue
          following.drop(id)
        }
        for (const resource of entries) {
          const previous = resourceRegistrations.get(resource.id)
          if (previous?.revision === resource.navigationRevision) continue
          const dispose = registry.register({
            id: resource.id,
            title: resource.title,
            component: FacetAwareResourcePanel,
            hiddenFromAdd: true,
            beforeClose: () => resources.close(resource.id),
          })
          previous?.dispose()
          resourceRegistrations.set(resource.id, { dispose, revision: resource.navigationRevision, record: resource })
          if (terminalSource.admit(resource.id)) continue
          if (facetAdmission.admit(resource.id)) continue
          if (workbench) {
            const owner = placedIn(resource.id)
            if (owner === undefined && takeFacetPlace(resource)) continue
            if (takeOrphanPlace(resource)) continue
            // Startup projection is passive; only the declarer's explicit
            // place/focus action reveals a closed pane after admission.
            const home = threadFacets.follows(resource) ? facetHome.get(resource.kind) : undefined
            openInRegion(owner?.[0] ?? savedRegionOf(resource.id) ?? home ?? 'right', resource.id, false)
          }
        }
        following.scheduleRebind()
      }
      const off = resources.subscribe(sync)
      const offMode = ctx.get('mainSurface')?.subscribe(sync)
      const offScreen = facetThread.subscribe(sync)
      sync()
      return () => {
        off()
        offMode?.()
        offScreen()
        following.dispose()
        for (const entry of resourceRegistrations.values()) entry.dispose()
        resourceRegistrations.clear()
      }
    }, 'workbench: authorized resource panels')

    ctx.effect(
      () =>
        registry.subscribe(() => {
          if (!registry.hasOpenRequests()) return
          const target: WorkbenchRegionId =
            ctx.get('mainSurface')?.mode() === 'workbench' ? 'main' : ctx.get('rightPanel')?.mode() === 'dock' ? 'right' : 'main'
          for (const id of registry.takeOpenRequests()) {
            const definition = registry.get(id)
            if (definition === undefined) continue
            const api = regions.get(target)
            if (api !== undefined) openIn(target)(definition, api)
            else openInRegion(target, id)
          }
        }),
      'workbench: single open-request router',
    )

    /** The same browser-owned controller serves every toggle, including native shortcut adapters. */
    const ToggleRightPanel = (): JSX.Element | null => {
      const shown = paneVisibility.useValue()
      return shown ? null : (
        <DropdownMenuItem onSelect={dockActions.open}>
          <PanelRightOpenIcon aria-hidden />
          {translate('openRightPane')}
        </DropdownMenuItem>
      )
    }

    /** Show or hide the bottom panel from a surface's own header. */
    const ToggleBottomPanel = decorate(() => {
      const settings = useSettings(workbenchSettings)
      const shown = settings.value?.bottomPanel === 'shown'
      const label = shown ? translate('hideBottomPanel') : translate('showBottomPanel')
      return (
        <DropdownMenuItem onSelect={() => switchBottomPanel?.(!shown)}>
          <PanelBottomIcon aria-hidden />
          {label}
        </DropdownMenuItem>
      )
    })

    const destinationLabel = (region: WorkbenchRegionId): string => {
      if (region === 'main') return translate('moveToMainView')
      if (region === 'bottom') return translate('moveToBottomPanel')
      if (region === 'left') return translate('moveToLeft')
      return translate('moveToDock')
    }

    /**
     * Move a panel to another region, or to its own full main-view page. The
     * header actions hand the menu the live api and the ids the surface shows:
     * this component mounts with the header, before Dockview reports ready, so a
     * captured instance would still be null on first render.
     */
    const MoveMenu = decorate((props: { readonly api: DockviewApi | null; readonly openIds: readonly string[]; readonly from: WorkbenchRegionId }) => {
      const api = props.api
      const active = api?.activePanel
      const movable =
        active === undefined ? [] : [{ definition: { title: active.title, mainPanelId: panelMainTarget({ panel: active, registry }) }, panelId: active.id }]
      if (api === null || movable.length === 0) return null
      // The left region is always mounted behind the rail (b:952m); an older sidebar without it registers no reveal.
      const destinations = (['left', 'right', 'bottom', 'main'] as const).filter(
        destination => destination !== props.from && (destination !== 'left' || revealLeftPanel !== undefined),
      )
      // One flat list: a submenu per panel costs a hover for a choice that is
      // almost always one panel and one destination. The panel's title only
      // appears when more than one panel could move.
      const entries = destinations.flatMap(destination =>
        movable.flatMap(({ definition, panelId }) => {
          const target = definition.mainPanelId
          if (destination === 'main' && ctx.get('mainSurface')?.mode() !== 'workbench' && (target === undefined || !isMainPanelId(target))) return []
          const label = movable.length === 1 ? destinationLabel(destination) : `${definition.title}: ${destinationLabel(destination)}`
          return [{ key: `${destination}:${panelId}`, label, run: () => movePanelTo(props.from, api, destination, panelId) }]
        }),
      )
      if (entries.length === 0) return null
      return (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <MoveIcon aria-hidden />
            {translate('moveTabTo')}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {entries.map(entry => (
              <DropdownMenuItem key={entry.key} onSelect={entry.run}>
                {entry.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )
    })

    // Named layouts: one arrangement per region, captured from the live
    // surfaces and written back through the same stores, so a region that is
    // not mounted yet still receives the layout when it opens.
    const layoutStores = { main: store, dock: dockStore, bottom: bottomStore, left: leftStore }
    /**
     * Keep in sidebar (b:952m): dock a panel in the left region as a stacked pane under the Sidebar pane, taking it out
     * of another region, or take it out of the left region. Requests wait for the left region to mount.
     */
    const applyLeftKeeps = (): void => {
      const left = regions.get('left')
      if (left === undefined) return
      const requests = WorkbenchPorts.leftKeep().take()
      if (requests.length === 0) return
      for (const request of requests) {
        const definition = registry.get(request.viewId) ?? registry.list().find(panel => panel.mainPanelId === request.viewId)
        if (definition === undefined) continue
        const existing = left.getPanel(definition.id)
        if (!request.keep) {
          if (existing !== undefined) left.removePanel(existing)
          continue
        }
        if (existing !== undefined) continue
        for (const [, api] of regions.entries()) {
          if (api === left) continue
          const elsewhere = api.getPanel(definition.id)
          if (elsewhere !== undefined) api.removePanel(elsewhere)
        }
        const sidebar = left.getPanel(SIDEBAR_PANE_ID)
        left.addPanel(
          sidebar === undefined
            ? { id: definition.id, component: WORKBENCH_COMPONENT, title: definition.title, inactive: true }
            : {
                id: definition.id,
                component: WORKBENCH_COMPONENT,
                title: definition.title,
                position: { referencePanel: sidebar, direction: 'below' },
                initialHeight: 260,
                inactive: true,
              },
        )
      }
      leftStore.set(left.toJSON())
    }
    ctx.effect(() => WorkbenchPorts.leftKeep().subscribe(applyLeftKeeps), 'workbench: keep-in-sidebar requests')
    const resetLayout = (): void => {
      if (resettingLayout) return
      resettingLayout = true
      sidebarPreviewMigration.reset()
      try {
        WorkbenchReset.run({
          rootStores: layoutStores,
          sideStore,
          nestedStores: nestedLayoutStores,
          regions,
          sideSurfaces: nativeAside.surfaces,
          clearScopeLayouts: () => semanticLayouts.remove(),
          discardPendingPlacements: () => {
            terminalSource.clear()
            newThreadSource.clear()
            pendingOpen.clear()
            registry.takeOpenRequests()
            nativeAside.reset()
            semanticPanelOpener = newSemanticPanelOpener()
          },
          restoreMain: () => {
            resettingLayout = false
            WorkbenchPorts.layoutReset().notify()
            const main = regions.get('main')
            if (ctx.get('mainSurface')?.mode() === 'workbench') {
              const channel = workbenchTabs()
              const snapshot = channel.getSnapshot()
              const currentId = snapshot.currentSessionId
              if (
                snapshot.enabled &&
                currentId !== undefined &&
                ctx.sessions.list.getSnapshot().ids.some(id => id === currentId) &&
                !snapshot.tabs.some(tab => tab.target.kind === 'thread' && tab.target.sessionId === currentId)
              )
                channel.actions.open({ kind: 'thread', sessionId: currentId }, true)
              syncMainTabs?.()
              if (main !== undefined) {
                const tabId = WorkbenchReset.conversation(main, registry, channel.getSnapshot())
                if (tabId !== undefined) channel.actions.activate(tabId)
              } else openInRegion('main', 'conversation')
            } else if (main !== undefined) WorkbenchLayout.applyDefaultLayout(main, registry.list(), 'editor')
            // Persist before the next Dockview layout event or a remount.
            if (main !== undefined) store.set(main.toJSON())
          },
          restoreLeft: () => {
            const left = regions.get('left')
            if (left !== undefined) {
              WorkbenchLayout.applyDefaultLayout(left, registry.list(), 'threads')
              seatSidebarPreview(left)
              leftStore.set(left.toJSON())
            }
            // The frame can reveal a not-yet-mounted left view idempotently.
            // Older client bundles retain the declaring sidebar's guarded toggle.
            const sidebar = ctx.get('frameSidebar')
            if (sidebar !== undefined) sidebar.show()
            else revealLeftPanel?.()
          },
        })
      } finally {
        resettingLayout = false
      }
    }
    const captureLayout = (): SavedLayout =>
      captureLayoutArrangement({
        rootStores: layoutStores,
        nestedStores: nestedLayoutStores,
        regions,
        presentation: { bottomShown: (ctx.get('frameBottom')?.height() ?? 0) > 0, rightMode: ctx.get('rightPanel')?.mode() ?? 'native' },
      })
    const applyLayout = (layout: SavedLayout): void => {
      restoreLayoutArrangement(layout, {
        rootStores: layoutStores,
        nestedStores: nestedLayoutStores,
        regions,
        setBottomShown: shown => switchBottomPanel?.(shown),
        setRightMode: mode => switchRightPanel?.(mode),
      })
      // Named and scope-restored layouts can still carry retired global aliases.
      // Reconcile through the same canonical tab owner used at startup.
      syncMainTabs?.()
    }

    const LayoutRow = decorate((props: { readonly name: string; readonly onApplied: () => void }) => {
      const [editing, setEditing] = useState(false)
      const [draft, setDraft] = useState(props.name)
      const layouts = savedLayouts.useValue()
      const confirmRename = (): void => {
        const next = draft.trim()
        if (next.length === 0) return
        savedLayouts.set(SavedLayouts.renamed(layouts, props.name, next))
        setEditing(false)
      }
      return (
        <div className="dshx:flex dshx:items-center dshx:justify-between dshx:gap-2 dshx:py-1">
          {editing ? (
            <>
              <Input aria-label={translate('renameLayout')} value={draft} onChange={event => setDraft(event.target.value)} />
              <div className="dshx:flex dshx:items-center dshx:gap-1">
                <Button size="sm" variant="ghost" onClick={confirmRename}>
                  {translate('renameLayout')}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                  {translate('cancel')}
                </Button>
              </div>
            </>
          ) : (
            <>
              <span className="dshx:truncate dshx:text-sm">{props.name}</span>
              <div className="dshx:flex dshx:items-center dshx:gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`${translate('applyLayout')} ${props.name}`}
                  onClick={() => {
                    const layout = savedLayouts.get()[props.name]
                    if (layout === undefined) return
                    applyLayout(layout)
                    props.onApplied()
                  }}
                >
                  {translate('applyLayout')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`${translate('renameLayout')} ${props.name}`}
                  onClick={() => {
                    setDraft(props.name)
                    setEditing(true)
                  }}
                >
                  {translate('renameLayout')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`${translate('deleteLayout')} ${props.name}`}
                  onClick={() => savedLayouts.set(SavedLayouts.without(savedLayouts.get(), props.name))}
                >
                  {translate('deleteLayout')}
                </Button>
              </div>
            </>
          )}
        </div>
      )
    })

    // Pane options › Manage layouts… (each surface's onManageLayouts) opens the dialog below.
    let showLayouts: (() => void) | undefined
    // The dialog outlives dropdown content. Opening it must not unmount its state
    // when the menu dismisses in response to the modal's focus transfer.
    const LayoutsDialog = decorate(() => {
      const [open, setOpen] = useState(false)
      useEffect(() => {
        showLayouts = () => setOpen(true)
        return () => {
          showLayouts = undefined
        }
      }, [])
      const [draft, setDraft] = useState('')
      const layouts = savedLayouts.useValue()
      const save = (): void => {
        const name = draft.trim()
        if (name.length === 0) return
        savedLayouts.set(SavedLayouts.with(layouts, name, captureLayout()))
        setDraft('')
      }
      return (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{translate('layoutsTitle')}</DialogTitle>
              <DialogDescription>{translate('layoutsHint')}</DialogDescription>
            </DialogHeader>
            <div className="dshx:flex dshx:flex-col dshx:gap-1">
              {SavedLayouts.names(layouts).map(name => (
                <LayoutRow key={name} name={name} onApplied={() => setOpen(false)} />
              ))}
              {SavedLayouts.names(layouts).length === 0 && <p className="dshx:text-sm dshx:text-muted-foreground">{translate('layoutEmpty')}</p>}
            </div>
            <DialogFooter>
              <Input
                aria-label={translate('layoutName')}
                placeholder={translate('layoutName')}
                value={draft}
                onChange={event => setDraft(event.target.value)}
              />
              <Button size="sm" disabled={draft.trim().length === 0} onClick={save}>
                {translate('saveLayout')}
              </Button>
              <DialogClose asChild>
                <Button size="sm" variant="ghost">
                  {translate('done')}
                </Button>
              </DialogClose>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )
    })

    ctx.slots.inject('sidebar.right.pane.tab', () =>
      ctx.slots.register(
        { name: 'sidebar.right.pane.tab', key: RIGHT_PANE_ID, locale: WORKBENCH_LOCALE_NAMESPACE },
        decorate(props => {
          useDockviewSheet()
          useDemoPanels()
          const [api, setApi] = useState<DockviewApi | null>(null)
          useLayoutEffect(() => {
            if (api !== null) return nativeAside.attach(props.sessionId, api)
          }, [api, props.sessionId])
          return (
            <WorkbenchView
              registry={registry}
              onResetLayout={resetLayout}
              store={sideStore}
              t={props.t}
              onApi={setApi}
              headerActions={context => <MoveMenu from="right" {...context} />}
            />
          )
        }),
      ),
    )

    // Keep the left Dockview mounted while its frame seat is collapsed. Its
    // navigation/thread panels can be moved like any other presentation panel.
    ctx.slots.inject('shell.left', () =>
      ctx.slots.register(
        { name: 'shell.left', locale: WORKBENCH_LOCALE_NAMESPACE },
        decorate(props => {
          useDockviewSheet()
          useDemoPanels()
          useLayoutEffect(() => {
            revealLeftPanel = () => {
              const sidebar = ctx.get('frameSidebar')
              if (sidebar !== undefined) sidebar.show()
              else if (props.collapsed) ctx.layout.toggleSidebar()
            }
            return () => {
              revealLeftPanel = undefined
            }
          }, [props.collapsed])
          const panels = useSyncExternalStore(registry.subscribe, registry.list, registry.list)
          // Sidebar registration is effect-owned; do not persist an empty first
          // layout before its two independent renderers have registered.
          if (
            !panels.some(panel => panel.id === 'dshfiles-thread-sidebar.workbench-threads') ||
            !panels.some(panel => panel.id === 'dshfiles-thread-sidebar.workbench-navigation') ||
            !panels.some(panel => panel.id === SidebarPreviewMigration.panelId)
          )
            return null
          return (
            <div style={props.collapsed ? { display: 'none' } : { display: 'flex', flex: 1, minHeight: 0, minWidth: 0 }}>
              <WorkbenchView
                registry={registry}
                onResetLayout={resetLayout}
                store={leftStore}
                region="left"
                surface="left"
                visible={!props.collapsed}
                defaultLayout="threads"
                t={props.t}
                heading="Sidebar"
                onOpenPanel={openIn('left')}
                onDropPanel={handleDrop('left')}
                acceptDroppedPanel={acceptsForeignPanel}
                onApi={api => {
                  drainPendingOpen('left', api)
                  seatSidebarPreview(api)
                  // A keep request filed before the left region mounted is applied now (b:952m).
                  window.setTimeout(applyLeftKeeps, 0)
                }}
                onAddSurface={() => addNestedSurface('left')}
                headerActions={context => <MoveMenu from="left" {...context} />}
              />
            </div>
          )
        }),
      ),
    )

    // The global dock: one surface in the frame's right column whose panel set
    // and layout belong to the browser, not to a thread, so it survives every
    // thread switch. The frame renders it only while `rightPanel` asks for it.
    ctx.slots.inject('shell.dock', () =>
      ctx.slots.register(
        { name: 'shell.dock', locale: WORKBENCH_LOCALE_NAMESPACE },
        decorate(props => {
          useDockviewSheet()
          useDemoPanels()
          // The column reserves a track only while its occupant reports itself
          // shown, exactly as the native right sidebar does.
          const shown = props.shown !== false
          const phone = usePhoneWidth()
          const sheetOpen = usePhoneSheetOpen()
          const rightDockApi = useRef<DockviewApi | null>(null)
          const rightDockUnsubscribe = useRef<(() => void) | null>(null)
          useEffect(() => () => rightDockUnsubscribe.current?.(), [])
          // Opening the sheet resumes the last real view instead of "Choose a view" (P15), unless a panel request
          // already chose one (a Changes pill, a plugin's open).
          useEffect(() => {
            if (!phone || !sheetOpen) return
            const api = rightDockApi.current
            if (api === null) return
            const target = PhoneRightPaneModel.resumePanel({
              activeId: api.activePanel?.id,
              lastId: lastPhoneRightPanel(),
              available: id => api.getPanel(id) !== undefined,
            })
            if (target !== undefined) api.getPanel(target)?.api.setActive()
          }, [phone, sheetOpen])
          useLayoutEffect(() => {
            if (shown) ctx.layout.openRightbar(true, false)
            else ctx.layout.closeRightbar()
            return () => ctx.layout.closeRightbar()
          }, [shown])
          const view = (
            <WorkbenchView
              registry={registry}
              onResetLayout={resetLayout}
              store={dockStore}
              region="right"
              surface="dock"
              defaultLayout="empty"
              visible={shown}
              unmountHiddenViews={phone}
              onClose={dockActions.close}
              t={props.t}
              heading={props.t('dockHeading')}
              onOpenPanel={openIn('right')}
              onDropPanel={handleDrop('right')}
              acceptDroppedPanel={acceptsForeignPanel}
              onApi={api => {
                drainPendingOpen('right', api)
                rightDockApi.current = api
                rightDockUnsubscribe.current?.()
                rightDockUnsubscribe.current = rememberPhoneRightPanel(api)
              }}
              onManageLayouts={() => showLayouts?.()}
              headerActions={context => (
                <>
                  <ToggleBottomPanel />
                  <MoveMenu from="right" {...context} />
                </>
              )}
            />
          )
          // Phone: the frame gives the right column no width, so the same surface rises as a bottom sheet instead.
          return phone ? (
            <PhoneSheet shown={shown && sheetOpen} heading="Thread panel" onClose={dockActions.close}>
              {view}
            </PhoneSheet>
          ) : (
            view
          )
        }),
      ),
    )

    // The bottom panel: the same panels in the frame's full-width row, opened
    // and closed through the frame's seat so its height belongs to the frame.
    // The experimental inspector also claims this single seat at priority 0
    // once its socket connects; ranking below it keeps boot independent of
    // which registration lands first.
    ctx.slots.inject('shell.bottom', () =>
      ctx.slots.register(
        { name: 'shell.bottom', locale: WORKBENCH_LOCALE_NAMESPACE, priority: -1 },
        decorate(props => {
          useDockviewSheet()
          useDemoPanels()
          const bottomSettings = useSettings(workbenchSettings)
          // The surface exists only while the setting asks for it and the owned
          // frame carries the row: the stock frame renders this seat
          // unconditionally, and a surface there would duplicate the panels the
          // main workbench already shows.
          if (bottomSettings.value?.bottomPanel !== 'shown' || ctx.get('frameBottom') === undefined) return null
          return (
            <WorkbenchView
              registry={registry}
              onResetLayout={resetLayout}
              store={bottomStore}
              region="bottom"
              surface="bottom"
              t={props.t}
              heading={props.t('bottomHeading')}
              onOpenPanel={openIn('bottom')}
              onDropPanel={handleDrop('bottom')}
              acceptDroppedPanel={acceptsForeignPanel}
              onApi={api => drainPendingOpen('bottom', api)}
              onClose={() => switchBottomPanel?.(false)}
              onManageLayouts={() => showLayouts?.()}
              headerActions={context => <MoveMenu from="bottom" {...context} />}
            />
          )
        }),
      ),
    )

    // The frame renders one owned dock; native is only the private closed-state
    // compatibility token. It never selects alternate right-pane chrome.
    const switchRightPanel = (mode: RightPanelMode): void => {
      if (mode === 'dock') dockActions.open()
      else dockActions.close()
    }
    const RightPanelModeReporter = decorate(() => {
      const settings = useSettings(workbenchSettings)
      const desktopShown = paneVisibility.useValue()
      const phone = usePhoneWidth()
      const sheetOpen = usePhoneSheetOpen()
      // A phone shows the dock only as its sheet, from this page's own open state.
      const shown = phone ? sheetOpen : desktopShown
      useLayoutEffect(() => {
        if (settings.value !== undefined || settings.status !== 'loading') migrateDockVisibility(settings.value?.rightPanel === 'dock' ? 'dock' : 'native')
      }, [settings.value, settings.status])
      const scope = settings.value?.rightPaneScope ?? 'thread'
      useLayoutEffect(() => {
        paneVisibility.setScope(scope)
      }, [scope])
      useLayoutEffect(() => {
        ctx.get('rightPanel')?.setMode(shown ? 'dock' : 'native')
      }, [shown])
      useEffect(() => () => ctx.get('rightPanel')?.setMode('native'), [])
      return null
    })
    // The row's presence lives outside the seat: the frame renders `shell.bottom`
    // only while the row is open, so the component that opens it must be mounted
    // regardless. `set` is what the header action and the command call.
    // b:4v6p: the main tab rows show unless showMainTabs is off; the stylesheet and the header seat read this document
    // attribute. The command flips the setting.
    let switchMainTabs: (() => void) | undefined
    const MainTabsPresence = decorate(() => {
      const settings = useSettings(workbenchSettings)
      const shown = settings.value?.showMainTabs !== false
      const settingsReady = settings.status !== 'loading'
      // One sidebar layout (b:952m): apply the sidebar's merge request once per browser (see shell-merge.ts).
      useEffect(() => {
        if (!settingsReady) return
        const merge = WorkbenchPorts.shellMerge()
        const apply = (): void => {
          const request = merge.take()
          if (request === undefined) return
          const plan = shellMergeDone.get()
            ? { savedLayouts: undefined, resetLeft: false, showMainTabs: request.former === 'docking' && request.firstOnHost }
            : ShellMerge.plan({ request, left: leftStore.get(), savedLayouts: savedLayouts.get() })
          if (plan.savedLayouts !== undefined) savedLayouts.set(plan.savedLayouts)
          if (plan.resetLeft) {
            leftStore.remove()
            const left = regions.get('left')
            if (left !== undefined) {
              WorkbenchLayout.applyDefaultLayout(left, registry.list(), 'threads')
              leftStore.set(left.toJSON())
            }
          }
          shellMergeDone.set(true)
          if (plan.showMainTabs) void settings.set('showMainTabs', true)
        }
        apply()
        return merge.subscribe(apply)
      }, [settings, settingsReady])
      useLayoutEffect(() => {
        document.documentElement.setAttribute(MAIN_TABS_ATTRIBUTE, shown ? 'shown' : 'hidden')
        return () => document.documentElement.removeAttribute(MAIN_TABS_ATTRIBUTE)
      }, [shown])
      useEffect(() => {
        switchMainTabs = () => void settings.set('showMainTabs', !shown)
        return () => {
          switchMainTabs = undefined
        }
      }, [settings, shown])
      return null
    })
    let switchBottomPanel: ((shown: boolean) => void) | undefined
    // One toggle for the header action and the keyboard: the row's own height says
    // whether it is open, so a chord pressed from any surface agrees with it.
    const toggleBottomPanel = (): void => {
      switchBottomPanel?.(ctx.get('frameBottom')?.height() === 0)
    }
    const BottomPanelPresence = decorate(() => {
      const settings = useSettings(workbenchSettings)
      const shown = settings.value?.bottomPanel === 'shown'
      useEffect(() => {
        switchBottomPanel = next => void settings.set('bottomPanel', next ? 'shown' : 'hidden')
        return () => {
          switchBottomPanel = undefined
        }
      }, [settings])
      useEffect(() => {
        const seat = ctx.get('frameBottom')
        if (shown) seat?.open()
        else seat?.close()
      }, [shown])
      useEffect(
        () => () => {
          ctx.get('frameBottom')?.close()
        },
        [],
      )
      return null
    })
    ctx.slots.inject('shell.overlay', () =>
      ctx.slots.register({ name: 'shell.overlay', id: 'dshfiles-workbench-right-panel', order: 44 }, RightPanelModeReporter),
    )
    ctx.slots.inject('shell.overlay', () =>
      ctx.slots.register({ name: 'shell.overlay', id: 'dshfiles-workbench-bottom-panel', order: 45 }, BottomPanelPresence),
    )
    ctx.effect(() => ctx.slots.register({ name: 'shell.overlay', id: 'dshfiles-workbench-main-tabs', order: 47 }, MainTabsPresence))
    ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'dshfiles-workbench-layout-dialog', order: 46 }, LayoutsDialog))

    const toggleRightPanel = dockActions.toggle

    const RESET_COMMAND_ID = 'workbench.resetLayout'
    const SHOW_TAB_ROWS_COMMAND_ID = 'workbench.showTabRows'
    const isShortcutCommandId = (value: string): value is ShortcutCommandId => /^[a-z][a-zA-Z0-9-]*(?:\.[a-zA-Z][a-zA-Z0-9-]*)+$/u.test(value)
    const MAIN_TABS_COMMAND_ID = 'workbench.toggleMainTabs'
    if (isShortcutCommandId(MAIN_TABS_COMMAND_ID)) {
      ctx.effect(
        () =>
          ctx.shortcuts.register({
            id: MAIN_TABS_COMMAND_ID,
            label: () => (mainTabsHidden() ? 'Layout: show tabs' : 'Layout: hide tabs'),
            aliases: ['tabs', 'tab strip', 'where are my tabs', 'show tabs', 'hide tabs', 'main tabs'],
            defaults: {},
            regions: ['page', 'editable'],
            modals: [],
            resolve: () => ({ status: 'handled', run: () => switchMainTabs?.() }),
          }),
        'workbench: show or hide the main tabs',
      )
    }
    if (isShortcutCommandId(SHOW_TAB_ROWS_COMMAND_ID)) {
      ctx.effect(
        () =>
          ctx.shortcuts.register({
            id: SHOW_TAB_ROWS_COMMAND_ID,
            label: () => 'Show tab rows',
            aliases: ['show', 'hidden tabs', 'tab row', 'tab bar', 'restore tabs'],
            defaults: {},
            regions: ['page', 'editable'],
            modals: [],
            resolve: () => ({
              status: 'handled',
              run: () => {
                for (const [, api] of regions.entries()) TabRows.showAll(api)
              },
            }),
          }),
        'workbench: reveal hidden tab rows',
      )
    }
    if (isShortcutCommandId(RESET_COMMAND_ID)) {
      ctx.effect(
        () =>
          ctx.shortcuts.register({
            id: RESET_COMMAND_ID,
            label: () => `${translate('title')}: ${translate('resetLayout')}`,
            // The two former sidebar layouts (b:952m) are this one now: their names find it.
            aliases: ['workbench', 'reset', 'layout', 'recover', 'conversation', 'composer', 'tabs', 'fixed layout', 'free docking', 'rail', 'sidebar'],
            // The palette/shortcut command lives outside every Dockview surface, so
            // it remains available when no main panel or header survived the layout.
            defaults: {},
            regions: ['page', 'editable'],
            modals: [],
            resolve: () => ({ status: 'handled', run: resetLayout }),
          }),
        'workbench: global layout recovery command',
      )
    }
    // The bottom-panel toggle arrives as a command, not as a Host shortcut row:
    // the browser owns `primary+J`, so `@dshfiles/shortcuts` binds the chord in its
    // capture listener and Settings › Shortcuts rebinds it there.
    const commands = metadata?.plugin
    if (commands === undefined) {
      console.warn(
        'workbench: this Host provides no command registry, so the bottom panel shortcut and palette entry are unavailable. Open the bottom panel from Pane options instead.',
      )
    }
    commands?.add(Command, bottomPanelCommand({ title: translate('toggleBottomPanel'), toggle: toggleBottomPanel, mac: navigator.platform.startsWith('Mac') }))
    const threadPanelToggleId = isShortcutCommandId(THREAD_PANEL_TOGGLE_ID) ? THREAD_PANEL_TOGGLE_ID : undefined
    if (threadPanelToggleId !== undefined) {
      // The one "Toggle thread panel": sidebar-right registers no toggle of its own while Workbench owns the panel, so
      // this command takes the original chord and the binding a user stored for it (thread-panel-command.ts).
      ctx.effect(() => {
        try {
          const release = ctx.shortcuts.register(
            threadPanelCommand({ id: threadPanelToggleId, label: () => translate('toggleRightPanel'), toggle: toggleRightPanel }),
          )
          const releaseMigration = migrateLegacyToggleBinding(ctx.shortcuts, threadPanelToggleId)
          return () => {
            releaseMigration()
            release()
          }
        } catch (error) {
          console.warn('workbench: the thread panel toggle command could not be registered; open the panel from Pane options instead', error)
          return () => undefined
        }
      }, 'workbench: thread panel toggle command')
    }
  },
})
