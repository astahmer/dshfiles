import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { EmptyState } from '@dshfiles/plugin-ui/components/page'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@dshfiles/plugin-ui/components/ui/dropdown-menu'
import { Columns2Icon, LayoutTemplateIcon, PlusIcon, RotateCcwIcon, Rows2Icon, SquareSplitHorizontalIcon, XIcon } from '@dshfiles/plugin-ui/icons'
import { cn } from '@dshfiles/plugin-ui/lib/utils'
import { missingPanelMessage } from './missing-panel.js'
import {
  DockviewReact,
  getPanelData,
  type DockviewApi,
  type DockviewDidDropEvent,
  type DockviewDndOverlayEvent,
  type DockviewGroupPanel,
  type DockviewReadyEvent,
  type DockviewTheme,
  type IDockviewPanelProps,
  type IDockviewHeaderActionsProps,
} from 'dockview-react'
import { createContext, useContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent } from 'react'
import { WorkbenchLayout, WORKBENCH_COMPONENT, type LayoutStore, type WorkbenchDefaultLayout } from './layout-store.js'
import { dockRenderer } from './dock-renderer.js'
import type { WorkbenchTranslate } from './locales.js'
import { workbenchRegions, type WorkbenchRegionId } from './dock-regions.js'
import type { WorkbenchPanelDefinition, WorkbenchPanelRegistry } from './registry.js'
import { SIDEBAR_PANE_ID } from './shell-merge.js'
import { createWorkbenchTab } from './workbench-tab.js'
import { NewViewChooser } from './new-view-chooser.js'
import { NewViewTabs, type NewViewSelection } from './new-view.js'
import { semanticTabMove } from './tab-panels.js'
import { workbenchTabs } from './tabs.js'
import type { LayoutStoreSurface } from './layout-store.js'
import { SurfaceAction } from './surface-action.js'
import { MainSurfaceGuard } from './main-surface-guard.js'
import { WindowFloatingGeometry } from './window-floating.js'
import { GroupMinimums } from './group-minimums.js'
import { TabRows } from './tab-row-visibility.js'
import { TabReveal } from './tab-reveal.js'
import { TabStripEdges } from './tab-strip-edges.js'
import { HiddenTabRowRestore, TabRowVoidMenu, type TabRowMenuTarget } from './tab-row-controls.js'
import { PanelChromeContext, type PanelChrome } from './header-seat.js'
import { usePhoneWidth } from './phone-sheet.js'
import { StripOverhang } from './strip-overhang.js'
import { FrameBatch } from './frame-batch.js'

/** Variables live in the injected dockview sheet (`dockview-theme.css`), mapped to the Host `--dsw-*` tokens. */
const workbenchTheme: DockviewTheme = { name: 'dshfiles', className: 'dshfiles-workbench-theme' }
const SurfaceVisibility = createContext(true)
/** One stable chrome value per Dockview panel, so the seat context does not re-render the panel on every render. */
const chromes = new WeakMap<IDockviewPanelProps['api'], PanelChrome>()
const chromeOf = (props: IDockviewPanelProps): PanelChrome => {
  const known = chromes.get(props.api)
  if (known !== undefined && known.containerApi === props.containerApi) return known
  const chrome = { api: props.api, containerApi: props.containerApi }
  chromes.set(props.api, chrome)
  return chrome
}

/** A panel dropped onto a surface, with that surface's own instance so the embedder can adopt it. */
export interface WorkbenchPanelDrop {
  readonly panelId: string
  readonly api: DockviewApi
  /** The group under the drop when a Dockview group target took it; absent over an empty surface. */
  readonly group?: DockviewGroupPanel
  readonly position?: 'left' | 'right' | 'top' | 'bottom' | 'center'
}

interface WorkbenchViewProps {
  readonly registry: WorkbenchPanelRegistry
  readonly store: LayoutStore
  readonly t: WorkbenchTranslate
  /** Phone: unmount workbench panels that are not visible, instead of keeping every hidden view mounted. */
  readonly unmountHiddenViews?: boolean
  /** Retained surfaces propagate real visibility to resource presenters without remounting their components. */
  readonly visible?: boolean
  /** Receives the Dockview API once the saved layout is restored, for callers that drive the layout (commands, tests). */
  readonly onApi?: (api: DockviewApi) => void
  /** `dock` is the global right-column surface: its default layout leads with the panel marked `dockDefault`. */
  readonly surface?: LayoutStoreSurface
  /** The region this surface is, registered page-wide so a panel can move between regions. */
  readonly region?: WorkbenchRegionId
  /** A panel dropped here from another region's drag: the embedder adopts it and drops the source's copy. */
  readonly onDropPanel?: (drop: WorkbenchPanelDrop) => void
  /** Admission shared by native Dockview targets and the foreign empty-edge fallback. */
  readonly acceptPanel?: (panelId: string) => boolean
  /**
   * Whether a drag from another region is accepted over this surface. Dockview
   * asks through the api's own event, which has no React prop.
   */
  readonly acceptDroppedPanel?: (event: DockviewDndOverlayEvent) => void
  /**
   * Routes singleton views and launchers through the embedder.
   */
  readonly onOpenPanel?: (definition: WorkbenchPanelDefinition, api: DockviewApi, target?: NewViewSelection) => void
  /** Renders a close control in the header, for a surface the embedder can hide. */
  readonly onClose?: () => void
  /** Composed workspaces reset all presentation owners together, not only this Dockview. */
  readonly onResetLayout?: () => void
  /** Opens the saved-layouts dialog; the Pane options menu offers it in its own group when given. */
  readonly onManageLayouts?: () => void
  /** Header text; defaults to the workbench title. */
  readonly heading?: string
  /** Main-seat first-run layout; legacy surfaces retain their existing defaults. */
  readonly defaultLayout?: WorkbenchDefaultLayout
  readonly onAddSurface?: () => void
  /**
   * Per-surface actions in the view's header, given the live API and the open
   * panel ids, so a surface can offer the moves it owns. They form the menu's
   * first group (panels: open, show, move), so each item carries an icon.
   */
  readonly headerActions?: (context: { readonly api: DockviewApi | null; readonly openIds: readonly string[]; readonly menu: true }) => JSX.Element | null
}

const usePanelDefinitions = (registry: WorkbenchPanelRegistry) => useSyncExternalStore(registry.subscribe, registry.list, registry.list)

const Chooser = (props: {
  readonly registry: WorkbenchPanelRegistry
  readonly visible: boolean
  readonly onSelect: (definition: WorkbenchPanelDefinition) => void
  readonly onRun: () => void
}): JSX.Element => <NewViewChooser definitions={usePanelDefinitions(props.registry)} onSelect={props.onSelect} onRun={props.onRun} autoFocus={props.visible} />

/** What a surface with no saved layout of its own opens with, by the region it is. */
const defaultLayoutOf = (surface: WorkbenchViewProps['surface']): WorkbenchDefaultLayout =>
  surface === 'dock' || surface === 'bottom' || surface === 'side-panel' || surface?.startsWith('nested/') ? 'empty' : 'editor'

export const WorkbenchView = (props: WorkbenchViewProps): JSX.Element => {
  const { registry, store, t, acceptPanel, acceptDroppedPanel, onOpenPanel, region } = props
  const parentVisible = useContext(SurfaceVisibility)
  const defaultLayout = props.defaultLayout ?? defaultLayoutOf(props.surface)
  const permanentCentre = region === 'main' || props.surface === 'main'
  const windowFloats = WindowFloatingGeometry.supports(region)
  const dropBoundary = useRef<HTMLDivElement>(null)
  const [api, setApi] = useState<DockviewApi | null>(null)
  // A Dockview creation option: the renderer never changes for the life of this surface.
  const [defaultRenderer] = useState(() => dockRenderer(props.unmountHiddenViews === true))
  const [openIds, setOpenIds] = useState<readonly string[]>([])
  const selectView = useRef<(definition: WorkbenchPanelDefinition, target?: NewViewSelection) => void>(() => undefined)

  const rowVisibility = useRef<ReturnType<typeof TabRows.retain>>()
  const groupMinimums = useRef<ReturnType<typeof GroupMinimums.retain>>()
  const [rowMenu, setRowMenu] = useState<TabRowMenuTarget | null>(null)
  useLayoutEffect(
    () => () => {
      rowVisibility.current?.dispose()
      groupMinimums.current?.dispose()
    },
    [],
  )

  const components = useMemo(() => {
    const RegisteredPanel = (panelProps: IDockviewPanelProps): JSX.Element => {
      const surfaceVisible = useContext(SurfaceVisibility)
      const id = panelProps.api.id
      const sourceId = NewViewTabs.sourceId(panelProps.params, id)
      const visible = useSyncExternalStore(
        listener => {
          const subscription = panelProps.api.onDidVisibilityChange(listener)
          return () => subscription.dispose()
        },
        () => panelProps.api.isVisible,
      )
      const active = useSyncExternalStore(
        listener => {
          const subscription = panelProps.containerApi.onDidActivePanelChange(listener)
          return () => subscription.dispose()
        },
        () => panelProps.containerApi.activePanel?.id === id,
      )
      const definition = useSyncExternalStore(
        registry.subscribe,
        () => registry.get(sourceId),
        () => registry.get(sourceId),
      )
      const activateOnPointer = (event: PointerEvent<HTMLDivElement>): void => {
        if (event.button !== 0 || definition?.tabId === undefined) return
        const ElementClass = event.currentTarget.ownerDocument.defaultView?.Element
        // A nested surface's own body owns its gesture, not an outer presenter.
        if (ElementClass !== undefined && event.target instanceof ElementClass && event.target.closest('[data-workbench-panel-id]') !== event.currentTarget)
          return
        // Pointer capture precedes the browser's default focus. Transfer DOM
        // ownership first so an old pane's focus echo cannot undo this intent.
        if (!event.currentTarget.contains(event.currentTarget.ownerDocument.activeElement)) event.currentTarget.focus({ preventScroll: true })
        workbenchTabs().actions.activate(definition.tabId)
      }
      if (NewViewTabs.isChooser(id) || definition?.newView === true) {
        return (
          <div
            data-workbench-panel-id={id}
            tabIndex={-1}
            className="dshx:group dshx:relative dshx:h-full dshx:min-h-0"
            onPointerDownCapture={activateOnPointer}
          >
            <HiddenTabRowRestore api={panelProps.api} containerApi={panelProps.containerApi} />
            <Chooser
              registry={registry}
              visible={active && visible && surfaceVisible}
              onSelect={definition => selectView.current(definition, { group: panelProps.api.group, replacePanelId: id })}
              onRun={() => (definition?.tabId === undefined ? panelProps.api.close() : workbenchTabs().actions.close(definition.tabId))}
            />
          </div>
        )
      }
      if (definition === undefined) {
        // The saved layout keeps the id and the last title; only the title is fit to show.
        const message = missingPanelMessage(id, panelProps.api.title)
        return (
          <div data-workbench-panel-id={id} className="dshx-root dshx:group dshx:relative dshx:flex dshx:h-full dshx:flex-col dshx:justify-center">
            <HiddenTabRowRestore api={panelProps.api} containerApi={panelProps.containerApi} />
            <EmptyState action={{ label: t('closePanel'), onSelect: () => panelProps.api.close() }}>
              {'params' in message ? t(message.key, message.params) : t(message.key)}
            </EmptyState>
          </div>
        )
      }
      const Panel = definition.component
      return (
        // Keyed main views can contain fixed-position native chrome. Its containing
        // block must be this pane, never the window or a neighboring pane's controls.
        <div
          data-workbench-panel-id={id}
          tabIndex={-1}
          className="dshx:group dshx:relative dshx:h-full dshx:min-h-0 dshx:min-w-0"
          style={{ contain: 'layout paint' }}
          onPointerDownCapture={activateOnPointer}
        >
          {/* The Sidebar pane (b:952m) is the old Fixed column: no hover control over its list; ⌘K Show tab rows restores its row. */}
          {id === SIDEBAR_PANE_ID ? null : <HiddenTabRowRestore api={panelProps.api} containerApi={panelProps.containerApi} />}
          {/* A thread panel seats its conversation header in this group's tab row (one header row, T1.4). */}
          <PanelChromeContext.Provider value={chromeOf(panelProps)}>
            <Panel
              panelId={id}
              visible={visible && surfaceVisible}
              onClose={() => {
                // A definition rejects the close by throwing; the occurrence then stays.
                try {
                  definition.beforeClose?.()
                } catch {
                  return
                }
                panelProps.api.close()
              }}
            />
          </PanelChromeContext.Provider>
        </div>
      )
    }
    return { [WORKBENCH_COMPONENT]: RegisteredPanel }
  }, [registry, t])

  const onReady = (event: DockviewReadyEvent): void => {
    rowVisibility.current?.dispose()
    // Observe group-model additions before native restoration populates members.
    rowVisibility.current = TabRows.retain(event.api, () => store.set(event.api.toJSON()))
    groupMinimums.current?.dispose()
    groupMinimums.current = GroupMinimums.retain(event.api)
    if (windowFloats && dropBoundary.current !== null) WindowFloatingGeometry.prepare(dropBoundary.current)
    WorkbenchLayout.restoreLayout(event.api, store, registry.list(), defaultLayout)
    // Dockview only reports layout changes for later gestures, so without this a freshly applied default layout would
    // stay unsaved until the first drag: a reload would rebuild it from the default instead of restoring what it was.
    store.set(event.api.toJSON())
    setApi(event.api)
  }

  // The surface answers for its region while it is mounted, so a drop in any
  // other region can find the panel here and take it away.
  const onApi = useRef(props.onApi)
  onApi.current = props.onApi
  useLayoutEffect(() => {
    if (api === null) return
    const unregister = props.region === undefined ? undefined : workbenchRegions().set(props.region, api)
    const releaseCentre = permanentCentre ? MainSurfaceGuard.retain(api) : undefined
    // The owner may immediately adopt queued panels at handoff. Observe layout
    // changes before that callback: Dockview can flush them before passive effects.
    const persist = api.onDidLayoutChange(() => store.set(api.toJSON()))
    // Call only after this API is addressable. Inline callback identity changes
    // must not retrigger adoption/navigation on every parent render.
    onApi.current?.(api)
    if (props.region === undefined) {
      for (const id of registry.takeOpenRequests()) {
        selectView.current(registry.get(id) ?? { id, title: id, component: () => null })
      }
    }
    if (api.panels.length === 0) NewViewTabs.open(api)
    // Startup adoption may be buffered or suppressed by Dockview's initialization
    // phase. The ready handoff must persist its final state, not the empty default.
    store.set(api.toJSON())
    return () => {
      releaseCentre?.()
      persist.dispose()
      unregister?.()
    }
  }, [api, props.region, registry, store, permanentCentre])

  useEffect(() => {
    if (api === null) return
    const releaseReveal = TabReveal.retain(api)
    const releaseEdges = TabStripEdges.retain(api)
    return () => {
      releaseEdges()
      releaseReveal()
    }
  }, [api])

  const emptyPane = useRef({ visible: props.visible, onClose: props.onClose })
  emptyPane.current = { visible: props.visible, onClose: props.onClose }
  // The right pane's last view, so reopening an emptied pane brings it back in one click instead of the chooser (F20).
  const lastRightView = useRef<{ readonly id: string; readonly title: string; readonly params: object | undefined } | undefined>(undefined)
  useLayoutEffect(() => {
    if (api === null || region !== 'right') return
    const removal = api.onDidRemovePanel(panel => {
      if (!NewViewTabs.isChooser(panel.id)) lastRightView.current = { id: panel.id, title: panel.title ?? panel.id, params: panel.params }
    })
    return () => removal.dispose()
  }, [api, region])
  useLayoutEffect(() => {
    if (api === null || region !== 'right') return
    let panelCount = api.panels.length
    // API add/remove events are suppressed during native movingLock, and model
    // removals can expose a transient zero halfway through a split or float.
    // Decide only after the whole mutation, counting floats as well as the grid.
    const mutation = api.onDidMutateLayout(event => {
      const emptied = panelCount > 0 && api.panels.length === 0
      panelCount = api.panels.length
      // The pane's own stand-in chooser has done its job once a view sits beside it (after the mutation settles).
      if (panelCount > 1) queueMicrotask(() => NewViewTabs.dropPlaceholders(api))
      if (event.kind === 'load' || event.kind === 'clear') return
      if (emptied && emptyPane.current.visible !== false) emptyPane.current.onClose?.()
    })
    return () => mutation.dispose()
  }, [api, region])

  useLayoutEffect(() => {
    // The retained API stays empty after auto-close. A manual reopen restores the
    // view it last showed, unless another pane holds it now or its owner withdrew
    // it (a closed native Terminal); with none it needs a chooser. An explicit
    // resource admission already populated it first.
    if (api === null || region !== 'right' || props.visible === false || api.panels.length > 0) return
    const last = lastRightView.current
    if (last === undefined || workbenchRegions().holds(last.id) || registry.get(NewViewTabs.sourceId(last.params, last.id)) === undefined)
      NewViewTabs.openPlaceholder(api)
    else if (last.params === undefined) api.addPanel({ id: last.id, title: last.title, component: WORKBENCH_COMPONENT })
    else api.addPanel({ id: last.id, title: last.title, component: WORKBENCH_COMPONENT, params: last.params })
  }, [api, region, props.visible, registry])

  // Admission is checked before native mutation too, not only after a drop.
  useEffect(() => {
    if (api === null || acceptPanel === undefined) return
    const subscription = api.onWillDrop(event => {
      const id = event.getData()?.panelId
      if (id === undefined || id === null || acceptPanel?.(id) !== false) return
      event.preventDefault()
      event.nativeEvent.stopPropagation()
    })
    return () => subscription.dispose()
  }, [api, acceptPanel])

  // Dockview checks the drop overlay against this event; accepting a transfer
  // from another region is what lets a panel be dropped here at all.
  useEffect(() => {
    if (api === null || acceptDroppedPanel === undefined) return
    const subscription = api.onUnhandledDragOver(event => {
      const id = event.getData()?.panelId
      if (id !== undefined && id !== null && acceptPanel?.(id) === false) return
      acceptDroppedPanel?.(event)
    })
    return () => subscription.dispose()
  }, [api, acceptDroppedPanel, acceptPanel])

  const onDidDrop = (event: DockviewDidDropEvent): void => {
    const panelId = event.getData()?.panelId
    if (api === null || panelId === undefined || panelId === null || acceptPanel?.(panelId) === false) return
    props.onDropPanel?.(event.group === undefined ? { panelId, api, position: event.position } : { panelId, api, group: event.group, position: event.position })
  }

  // The wrapper answers for a foreign panel the surface's own targets refused:
  // Dockview's group, tab and content targets accept one through
  // `onUnhandledDragOver`, but its layout-edge target refuses a foreign view
  // outright, so a drop over an empty surface reaches no Dockview handler at
  // all. A drop one of its targets did take stops propagating before here. The
  // depth counts the child boundaries a drag crosses, so the mark only shows
  // while it is genuinely over the surface.
  const foreignDragDepth = useRef(0)
  const [foreignDragOver, setForeignDragOver] = useState(false)

  const enterForeignDrag = (): void => {
    foreignDragDepth.current += 1
    if (foreignDragDepth.current === 1) setForeignDragOver(true)
  }

  const leaveForeignDrag = (): void => {
    foreignDragDepth.current = Math.max(0, foreignDragDepth.current - 1)
    if (foreignDragDepth.current === 0) setForeignDragOver(false)
  }

  const endForeignDrag = (): void => {
    foreignDragDepth.current = 0
    setForeignDragOver(false)
  }

  useLayoutEffect(() => {
    const boundary = dropBoundary.current
    if (!windowFloats || boundary === null || api === null) return
    return WindowFloatingGeometry.retain(boundary, api)
  }, [api, windowFloats])
  const dropPanel = props.onDropPanel
  useLayoutEffect(() => {
    const boundary = dropBoundary.current
    if (boundary === null || api === null) return
    // Outer Dockviews see capture before an inner surface. Veto their overlay
    // before they mark the event used, leaving the deepest surface in charge.
    const overlay = api.onWillShowOverlay(event => {
      const target = event.nativeEvent.target
      if (!(target instanceof Element)) return
      const owner = target.closest('[data-workbench-surface]')
      if (owner !== null && owner !== boundary) event.preventDefault()
    })
    // Dockview listens natively. React's delegated bubble runs after a containing
    // Dockview, so contain the gesture at this boundary, after our own targets.
    const onOver = (event: DragEvent): void => {
      const transfer = getPanelData()
      if (transfer === undefined) return
      event.stopPropagation()
      if (transfer.viewId === api.id || transfer.panelId === null || acceptPanel?.(transfer.panelId) === false) return
      event.preventDefault()
    }
    const onEnter = (event: DragEvent): void => {
      const transfer = getPanelData()
      if (transfer === undefined) return
      event.stopPropagation()
      if (transfer.viewId === api.id || transfer.panelId === null || acceptPanel?.(transfer.panelId) === false) return
      event.preventDefault()
      enterForeignDrag()
    }
    const onDrop = (event: DragEvent): void => {
      const transfer = getPanelData()
      if (transfer === undefined) return
      event.stopPropagation()
      endForeignDrag()
      if (transfer.viewId === api.id || transfer.panelId === null || acceptPanel?.(transfer.panelId) === false) return
      event.preventDefault()
      dropPanel?.({ panelId: transfer.panelId, api })
    }
    boundary.addEventListener('dragover', onOver)
    boundary.addEventListener('dragenter', onEnter)
    boundary.addEventListener('dragleave', leaveForeignDrag)
    boundary.addEventListener('drop', onDrop)
    return () => {
      overlay.dispose()
      boundary.removeEventListener('dragover', onOver)
      boundary.removeEventListener('dragenter', onEnter)
      boundary.removeEventListener('dragleave', leaveForeignDrag)
      boundary.removeEventListener('drop', onDrop)
    }
  }, [api, acceptPanel, dropPanel])

  useEffect(() => {
    if (!foreignDragOver) return
    // A drag that ends anywhere else (Escape, or a target that took the drop)
    // must not leave the surface marked as the drop target.
    const reset = (): void => endForeignDrag()
    document.addEventListener('dragend', reset)
    return () => document.removeEventListener('dragend', reset)
  }, [foreignDragOver])

  const open = useCallback(
    (definition: WorkbenchPanelDefinition, selection?: NewViewSelection): void => {
      if (api === null) return
      const target = selection ?? {}
      target.group?.api.setActive()
      if (selection !== undefined && definition.allowMultiple !== false && !definition.hiddenFromAdd && definition.tabId === undefined) {
        const options = {
          id: `view/${definition.id}/${randomUUID()}`,
          component: WORKBENCH_COMPONENT,
          title: definition.title,
          params: { sourceId: definition.id },
        }
        const panel =
          target.group === undefined ? api.addPanel(options) : api.addPanel({ ...options, position: { referenceGroup: target.group, direction: 'within' } })
        if (target.replacePanelId !== undefined) registry.get(target.replacePanelId)?.beforeClose?.()
        NewViewTabs.completeSelection(api, panel.id, target)
        return
      }
      if (onOpenPanel !== undefined) onOpenPanel(definition, api, selection)
      else WorkbenchLayout.openPanel(api, definition)
      const snapshot = workbenchTabs().getSnapshot()
      const semantic = snapshot.tabs.find(tab => tab.target.kind === 'panel' && tab.target.panelId === definition.mainPanelId && tab.target.scope === undefined)
      const panel = api.panels.find(
        candidate => candidate.id === definition.id || (semantic !== undefined && registry.get(candidate.id)?.tabId === semantic.id),
      )
      if (panel === undefined) return
      if (target.replacePanelId !== undefined) registry.get(target.replacePanelId)?.beforeClose?.()
      NewViewTabs.completeSelection(api, panel.id, target)
    },
    [api, onOpenPanel, registry],
  )
  selectView.current = open

  useEffect(() => {
    if (api === null) return
    const syncOpenIds = (): void => {
      if (api.panels.length === 0 && region !== 'right') NewViewTabs.open(api)
      setOpenIds(api.panels.map(panel => panel.id))
    }
    syncOpenIds()
    const activate = api.onDidActivePanelChange(event => {
      const panel = event.panel
      const tabId = panel === undefined ? undefined : registry.get(panel.id)?.tabId
      if (event.origin !== 'user' || panel === undefined || tabId === undefined) return
      // Dockview also labels stale cross-region focus notifications as 'user'.
      // Only the target's actual body focus or its native keyboard tablist may
      // translate that notification into semantic navigation.
      const focused = panel.group.element.ownerDocument.activeElement
      const bodyOwnsFocus = focused?.closest('[data-workbench-panel-id]')?.getAttribute('data-workbench-panel-id') === panel.id
      const headerOwnsFocus = focused !== null && panel.group.element.contains(focused) && focused.closest('[role="tablist"]') !== null
      if (bodyOwnsFocus || headerOwnsFocus) workbenchTabs().actions.activate(tabId)
      else {
        // Rejecting an echo must also undo its local presentation drift. Never
        // pull the canonical tab from another region or navigate the actor.
        const activeTabId = workbenchTabs().getSnapshot().activeTabId
        const canonical = api.panels.find(candidate => registry.get(candidate.id)?.tabId === activeTabId)
        if (canonical !== undefined && api.activePanel?.id !== canonical.id) canonical.api.setActive()
      }
    })
    let userDrag: string | null = null
    const beforeDrag = api.onWillDragPanel(event => {
      userDrag = event.panel.id
    })
    const reorder = api.onDidMovePanel(event => {
      if (event.panel.id !== userDrag) return
      const channel = workbenchTabs()
      const move = semanticTabMove({
        movedPanelId: event.panel.id,
        orderedPanelIds: event.panel.group.panels.map(panel => panel.id),
        registry,
        snapshot: channel.getSnapshot(),
      })
      if (move !== null) channel.actions.move(move.tabId, move.toIndex)
    })
    const finishDrag = (): void => {
      userDrag = null
    }
    document.addEventListener('dragend', finishDrag)
    const layoutChanges = api.onDidLayoutChange(syncOpenIds)
    // Standalone legacy views consume requests locally. Composed regions have
    // one routing owner in client.tsx, so retained/hidden surfaces cannot race.
    const takeOpenRequests = (): void => {
      // Saved layouts keep stable IDs, not outdated copy. Refresh only reusable
      // template titles; never overwrite semantic/user/resource occurrence names.
      // A template title is a qualified "Plugin: View" on either side: the new
      // definition's, or the saved one a template has since renamed to a plain
      // view name (DESIGN.md: pane titles carry no plugin name).
      for (const panel of api.panels) {
        const definition = registry.get(NewViewTabs.sourceId(panel.toJSON().params, panel.id))
        if (
          definition !== undefined &&
          definition.tabId === undefined &&
          !definition.hiddenFromAdd &&
          (definition.title.includes(': ') || (panel.title ?? '').includes(': ')) &&
          panel.title !== definition.title
        )
          panel.api.setTitle(definition.title)
      }
      if (region !== undefined) return
      for (const id of registry.takeOpenRequests()) open(registry.get(id) ?? { id, title: id, component: () => null })
    }
    takeOpenRequests()
    const unsubscribe = registry.subscribe(takeOpenRequests)
    return () => {
      layoutChanges.dispose()
      activate.dispose()
      beforeDrag.dispose()
      reorder.dispose()
      document.removeEventListener('dragend', finishDrag)
      unsubscribe()
    }
  }, [api, registry, region, open])

  // One chrome (council round 3 B1): the main region's top-left tab row starts after a folded sidebar's header row,
  // which overhangs the stage's corner (strip-overhang.ts); floating windows keep their own rows.
  useEffect(() => {
    if (api === null || region !== 'main') return
    const release = StripOverhang.mount()
    const mark = (): void =>
      StripOverhang.markRows(
        api.groups
          .filter(group => group.api.location.type === 'grid')
          .map(group => group.element.querySelector(':scope > .dv-tabs-and-actions-container'))
          .filter(row => row instanceof HTMLElement),
      )
    mark()
    // dockview already batches layout changes per microtask; this moves the read out of the click handler into the frame.
    const marks = new FrameBatch({ view: window, task: mark })
    const layout = api.onDidLayoutChange(marks.request)
    return () => {
      layout.dispose()
      marks.dispose()
      release()
    }
  }, [api, region])

  const Tab = useMemo(() => createWorkbenchTab(registry), [registry])
  // Dockview retains header components; refs keep callbacks and menu contents current.
  const actions = useRef({ props, api, openIds })
  actions.current = { props, api, openIds }
  const GroupActions = useMemo(
    () =>
      function GroupActions(groupProps: IDockviewHeaderActionsProps): JSX.Element {
        return (
          <SurfaceAction
            className="dshx:max-sm:size-11"
            label="New tab"
            icon={<PlusIcon aria-hidden />}
            iconOnly
            onPointerDown={event => event.stopPropagation()}
            onClick={event => {
              event.stopPropagation()
              NewViewTabs.open(groupProps.containerApi, groupProps.group)
            }}
          />
        )
      },
    [],
  )
  const PaneActions = useMemo(
    () =>
      function PaneActions(groupProps: IDockviewHeaderActionsProps): JSX.Element {
        const [, refresh] = useState(0)
        const groupCount = useSyncExternalStore(
          listener => {
            const subscription = groupProps.containerApi.onDidLayoutChange(listener)
            return () => subscription.dispose()
          },
          () => (permanentCentre ? MainSurfaceGuard.groups(groupProps.containerApi).length : groupProps.containerApi.groups.length),
        )
        // A phone shows the dock as one sheet: no split to make, the sheet's own Close puts it away, and the rest of
        // this menu (bottom panel, saved layouts, move a tab to another pane, reset) arranges panes a phone does not
        // show. It stays in the header on a wider window, and Reset layout stays in the command palette.
        const phone = usePhoneWidth()
        const current = actions.current
        if (phone) return <></>
        const canClose = permanentCentre
          ? MainSurfaceGuard.groups(groupProps.containerApi).some(group => group !== groupProps.group)
          : current.props.onClose !== undefined || groupCount > 1
        return (
          <div className="dshx-root dshx:flex dshx:items-center dshx:gap-0.5">
            <DropdownMenu
              onOpenChange={shown => {
                if (shown) {
                  groupProps.group.api.setActive()
                  refresh(version => version + 1)
                }
              }}
            >
              <DropdownMenuTrigger asChild>
                <SurfaceAction
                  label="Pane options"
                  icon={<SquareSplitHorizontalIcon aria-hidden />}
                  iconOnly
                  onPointerDown={event => event.stopPropagation()}
                />
              </DropdownMenuTrigger>
              {/* Groups: panels, then arrangement (split, Manage layouts…), then Reset layout alone and last: it discards the
                  arrangement. Kept clear of the window edge, since the trigger sits at the far right. */}
              <DropdownMenuContent align="end" collisionPadding={8}>
                {current.props.headerActions?.({ api: current.api, openIds: current.openIds, menu: true })}
                {/* The panels group can render nothing (no move, thread panel already open): a leading rule hides. */}
                <DropdownMenuSeparator className="dshx:first:hidden" />
                <DropdownMenuItem onSelect={() => NewViewTabs.open(groupProps.containerApi, groupProps.group, 'right')}>
                  <Columns2Icon aria-hidden />
                  {t('splitRight')}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => NewViewTabs.open(groupProps.containerApi, groupProps.group, 'below')}>
                  <Rows2Icon aria-hidden />
                  {t('splitDown')}
                </DropdownMenuItem>
                {current.props.onManageLayouts !== undefined && (
                  <DropdownMenuItem onSelect={current.props.onManageLayouts}>
                    <LayoutTemplateIcon aria-hidden />
                    {t('manageLayouts')}
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  onSelect={() => {
                    if (current.props.onResetLayout !== undefined) current.props.onResetLayout()
                    else {
                      store.remove()
                      WorkbenchLayout.applyDefaultLayout(groupProps.containerApi, registry.list(), defaultLayout)
                      onApi.current?.(groupProps.containerApi)
                      if (groupProps.containerApi.panels.length === 0) NewViewTabs.open(groupProps.containerApi)
                      store.set(groupProps.containerApi.toJSON())
                    }
                  }}
                >
                  <RotateCcwIcon aria-hidden />
                  {t('resetLayout')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            {canClose && (
              <SurfaceAction
                label="Close pane"
                icon={<XIcon aria-hidden />}
                iconOnly
                onClick={() => {
                  const neighbors = permanentCentre ? MainSurfaceGuard.groups(groupProps.containerApi) : groupProps.containerApi.groups
                  const neighbor = neighbors.find(group => group !== groupProps.group)
                  if (neighbor === undefined) {
                    if (!permanentCentre) current.props.onClose?.()
                  } else {
                    // Close a split, not its resources: merge its tabs into the neighbor.
                    for (const panel of [...groupProps.group.panels]) panel.api.moveTo({ group: neighbor, position: 'center' })
                  }
                }}
              />
            )}
          </div>
        )
      },
    [defaultLayout, registry, store, t, permanentCentre],
  )

  return (
    <SurfaceVisibility.Provider value={parentVisible && props.visible !== false}>
      <div data-workbench-region={region} className="dshx-root dshx:@container dshx:flex dshx:h-full dshx:min-h-0 dshx:min-w-0 dshx:flex-1 dshx:flex-col">
        <div
          className={cn('dshx:relative dshx:min-h-0 dshx:flex-1', foreignDragOver && 'dshx:ring-2 dshx:ring-ring/60 dshx:ring-inset')}
          ref={dropBoundary}
          data-workbench-surface=""
          data-workbench-window-floats={windowFloats ? '' : undefined}
          onContextMenu={event => {
            if (event.defaultPrevented || api === null) return
            const ElementClass = event.currentTarget.ownerDocument.defaultView?.Element
            if (ElementClass === undefined || !(event.target instanceof ElementClass)) return
            const row = event.target.closest('.dv-tabs-and-actions-container')
            if (row === null || row.closest('[data-workbench-surface]') !== event.currentTarget || event.target.closest('[role="tab"],button,input')) return
            const group = api.groups.find(candidate => candidate.element.contains(row))
            if (group === undefined) return
            event.preventDefault()
            event.stopPropagation()
            setRowMenu({ group, x: event.clientX, y: event.clientY })
          }}
        >
          <DockviewReact
            components={components}
            defaultTabComponent={Tab}
            leftHeaderActionsComponent={GroupActions}
            rightHeaderActionsComponent={PaneActions}
            defaultRenderer={defaultRenderer}
            {...(windowFloats ? { floatingGroupBounds: 'boundedWithinViewport' as const } : {})}
            theme={workbenchTheme}
            // A tab opening is not a state change to announce (DESIGN.md Announcements): dockview's own live region
            // said "X opened" on every switch.
            announcements={false}
            onReady={onReady}
            onDidDrop={onDidDrop}
          />
        </div>
        {api !== null && <TabRowVoidMenu api={api} target={rowMenu} dismiss={() => setRowMenu(null)} />}
      </div>
    </SurfaceVisibility.Provider>
  )
}
