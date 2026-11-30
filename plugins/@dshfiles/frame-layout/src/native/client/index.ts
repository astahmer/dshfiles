/**
 * Layout plugin, browser half: one register() call contributes AppFrame into
 * the runtime's built-in 'root' slot and, in the same breath, declares the
 * child slots (declaration = exclusive render authority), seats the
 * layout store (panel geometry), and wires the panel-action service face.
 * ctx.layout selects the main panel and controls column geometry; Session
 * selection belongs to the Session Controller. A second effect seats the theme
 * presenter, which projects ctx.theme snapshots onto document.body.
 */
import type { ClientContext } from '@dshfiles/dshx/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-theme/client'
import type { HostObservable, SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots'
import type { FrameBottomSeat, FrameSidebarSeat, ZenSeat } from '../../regions.ts'
import type { PanelInfo } from './service.ts'
import { AppFrame } from './AppFrame.tsx'
import type { AppFrameInjected } from './AppFrame.tsx'
import { createElement, type ComponentProps, type ComponentType } from 'react'
import { StatusStripSeat, type StatusStripProps } from './StatusStrip.tsx'
import { createLayoutStore } from './stores.ts'
import { LayoutController } from './service.ts'
import type { ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import { en, ja, es, fr, de, ru, pt, zh } from './shortcut-locales.ts'
import { ThemePresenter } from './theme-presenter.ts'
// Local delta (see README "Local delta"): upstream keeps every width in memory.
import { FrameWidthsModel } from '../../frame-widths.ts'
import { PanelRetentionModel } from '../../panel-retention.ts'
import { createMainSurfaceSeat } from '../../main-surface.ts'
import { createRightPanelSeat } from '../../right-panel.ts'
import { registerRootAcrossReloads } from '../../root-handoff.ts'
import { ZenMode } from '../../zen-mode.ts'

// Contract exports only (export-convergence rule: cross-package consumers
// keep a symbol exported; test-only/package-internal symbols live off /src).
// ILayout: the ctx.layout face consumers and test fakes type against.
// OwnerShare contracts below are the render-side halves registrants compose
// against; the frame components and the store factory are package-internal.
export { LayoutController } from './service.ts'
export type { ILayout, MainPanelId, PanelInfo } from './service.ts'

/** Selector hook over root-scoped panel selection. */
export type UsePanelInfo = SnapshotSelectorHook<PanelInfo>

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The outward face only; the concrete service stays inside this plugin. */
    layout: import('./service.ts').ILayout
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Layout keyboard command labels. */
    'shortcuts.layout': keyof typeof zh
  }

  interface GlobalStandardProps {
    /** Subscribe to the selected main panel independently of parent renders. */
    usePanelInfo: UsePanelInfo
  }

  interface SlotMap {
    // The 'root' entry itself is the runtime's built-in slot (declared
    // there); these are the frame's children, declared by the same
    // register() call that contributes AppFrame. Session owners never pass
    // sessionId: the framework injects it as a standard prop.
    /**
     * The whole left column. OCCUPIED by ui-sidebar's SidebarRoot, which
     * declares the workspace and settings seats inside it — registering here
     * replaces the navigation column outright rather than adding to it, and
     * the seats it declares disappear with it. To add something to the
     * sidebar, register into one of those inner seats instead.
     *
     * The occupant receives the frame's collapsed state, width and drawer mode.
     * Drawer content stays mounted while hidden; other browser columns retain
     * a compact control rail while collapsed.
     */
    'sidebar': { kind: 'single'; scope: 'root'; owner: SidebarOwnerProps }
    /**
     * Central panel selected by sidebar entry id. The reserved `conversation`
     * key hosts the Conversation; other keys receive no Session binding.
     */
    'main': { kind: 'keyed'; scope: 'root' }
    /**
     * The right column: a track the centre makes room for, or nothing. OCCUPIED
     * by the right Sidebar, which uses the resolved column width in normal
     * mode and covers the viewport in fullscreen, retaining the wide-screen
     * column reservation underneath.
     *
     * Whether the panel is shown, and whether it takes a track, is the
     * occupant's own recorded business — it reports the composition of its
     * expanded and presentation state through `ctx.layout`, and the frame sizes
     * the track and places the resize handle from that. The expand control is
     * not this column's: it is a button in the conversation header. The root
     * occupant decides when to render its Session-bound content.
     */
    'rightbar': { kind: 'single'; scope: 'root'; owner: RightbarOwnerProps }
    /**
     * Bottom content below the left and centre columns only. The right column
     * spans both rows, so opening the bottom never shortens the right pane.
     * The occupant owns its height, visibility, and controls. It receives no
     * Session binding and remains mounted across main-panel navigation.
     */
    'shell.bottom': { kind: 'single'; scope: 'root' }
    /**
     * Frame-wide floating layer, above every column and outside their scroll
     * containers. Deliberately generic and unowned by any feature: a badge, a
     * toast stack or a status pill all belong here, and entries order among
     * themselves. The layer itself is click-through — entries opt back into
     * pointer events — so an occupant never blocks the app underneath.
     *
     * This is the additive seat for a frame-wide surface of your own: a fresh
     * `id` is added beside the shipped entries instead of replacing them.
     */
    'shell.overlay': { kind: 'list'; scope: 'root' }
    /**
     * Window-chrome seat at the frame's top-left, over every main panel.
     * Mounted for narrow drawers and collapsed macOS desktop sidebars. macOS
     * traffic lights sit before it outside native fullscreen; browser controls
     * start at the frame edge.
     * OCCUPIED by ui-sidebar's reopen/New Session controls.
     *
     * While the seat is mounted the frame publishes
     * `--dsh-frame-leading-clearance` (the inline inset the seat's band
     * occupies, measured from the frame's left edge); a main panel whose
     * content reaches the top-left corner pads by it so nothing lands under
     * the lights or the controls.
     */
    'shell.leading': { kind: 'single'; scope: 'root' }
  }
}

// OwnerShare contracts — the render-side share the slot owner supplies at
// renderSlot. Registrants IMPORT these and compose their full component props
// from the framework-derived shares. Conversation business state and actions arrive through
// framework-standard hooks and each registrant's inject face, not owner props.

/** Sidebar owner share: live column state from the frame's concession solve. */
export interface SidebarOwnerProps {
  /** True when closed; a drawer is hidden, while other browser columns retain a rail. */
  collapsed: boolean
  /** Rendered sidebar width in px; a hidden drawer retains its expanded width. */
  width: number
  /** Present the retained sidebar content as an overlay drawer. */
  drawer: boolean
}

/** Right column owner share: resolved normal geometry and opening eligibility. */
export interface RightbarOwnerProps {
  /** Resolved normal panel width in px, not the saved preference; zero if it cannot fit. */
  width: number
  /** Current frame width in px. */
  viewportWidth: number
  /**
   * Whether a normal right panel can retain 300px beside a 400px center.
   * Before a narrow opening, includes the space from collapsing the left sidebar.
   */
  canShow: boolean
}

/** Renders last among `root` entries, so the reloaded frame wins the moment it registers. */
const ROOT_PLACEHOLDER_PRIORITY = 1_000
const RootPlaceholder = (): null => null

/** Required services (cordis fiber inject — the loader passes all module exports as an object plugin). */
export const inject = ['slots', 'theme', 'locale', 'shortcuts']

/**
 * Client plugin body: provide ctx.layout, then one register() call — AppFrame
 * into 'root' with its child-slot declarations, the layout store seat,
 * and the shared root instance supplying commands and the panel-info source.
 * @param ctx - client root context.
 * @param statusStrip - local delta (dshfiles): the strip the frame renders, decorated so it reads the frame's settings.
 * @param zen - local delta (dshfiles): the zen mode seat the frame draws and provides as `ctx.zen`.
 */
export function apply(ctx: ClientContext, statusStrip: ComponentType<StatusStripProps>, zen: ZenSeat): void {
  const Frame = (props: ComponentProps<typeof AppFrame>) =>
    createElement(StatusStripSeat.Provider, { value: statusStrip }, createElement(AppFrame, props))
  ctx.effect(() => ctx.locale.register('shortcuts.layout', { zh, en, ja, es, fr, de, ru, pt }), 'layout: command labels')
  const t = ctx.locale.bind('shortcuts.layout')

  ctx.effect(() => {
    // Headless profiles can instantiate client registrations without browser media APIs.
    const query = typeof matchMedia === 'function'
      ? matchMedia('(device-posture: folded) and (orientation: landscape)') : undefined
    const foldedLandscape: HostObservable<boolean> = {
      getSnapshot: () => query?.matches ?? false,
      subscribe: (listener) => {
        query?.addEventListener('change', listener)
        return () => { query?.removeEventListener('change', listener) }
      },
    }
    const handle = createLayoutStore()
    const instance = handle.create()
    FrameWidthsModel.restore(instance)
    const schedule = (run: () => void, delayMs: number): (() => void) => {
      const timer = window.setTimeout(run, delayMs)
      return () => window.clearTimeout(timer)
    }
    const disposeFrameWidths = FrameWidthsModel.persist({ instance, schedule })
    const store: typeof handle = { ...handle, create: () => instance }
    const panelRetention = PanelRetentionModel.create({
      activePanelId: () => instance.getSnapshot().panelInfo.activePanelId,
      panelKeys: () => ctx.slots.entries('main').flatMap(entry => entry.options.key === undefined ? [] : [entry.options.key]),
      release: keys => instance.actions.retainMainPanels(keys),
      schedule,
    })
    const retainMainPanels = (): void => panelRetention.check()
    // Workbench owns pane state/actions; the frame owns the cooperating port's
    // lifetime, independently of whether the right pane is currently visible.
    const rightPanel = createRightPanelSeat(instance)
    // Asking for the sidebar leaves zen, which hides it; the sidebar then shows as it was.
    const leaveZen = (): boolean => {
      if (!zen.on()) return false
      zen.set(false)
      return true
    }
    // Show reads the owned store, never a caller's potentially stale render props.
    const frameSidebar: FrameSidebarSeat = {
      show: () => {
        leaveZen()
        instance.actions.showSidebar()
      },
    }
    // The bottom row's seat: a plugin opens the row and the frame sizes it, so
    // the height survives a reload and one occupant cannot outlive the row.
    const frameBottom: FrameBottomSeat = {
      open: height => instance.actions.openBottom(height),
      close: () => instance.actions.closeBottom(),
      height: () => {
        const info = instance.getSnapshot().layoutInfo
        return info.bottomShown ? (info.bottom ?? 0) : 0
      },
    }
    const panelInfo: HostObservable<PanelInfo> = {
      getSnapshot: () => instance.getSnapshot().panelInfo,
      subscribe: listener => instance.subscribe(listener),
    }
    const panelRequests = new Set<(panelId: string | null) => void>()
    const layout = new LayoutController(instance.actions, id =>
      ctx.slots.entries('main').some(entry => entry.options.key === id), panelInfo, panelId => {
        for (const listener of panelRequests) listener(panelId)
      }, leaveZen)
    const disposePanelInfo = ctx.slots.provideRoot({ hooks: { panelInfo: layout.panelInfo } })
    const disposeService = ctx.reflect.provide('layout', layout)
    const disposeRightPanel = ctx.reflect.provide('rightPanel', rightPanel)
    const disposeMainSurface = ctx.reflect.provide('mainSurface', createMainSurfaceSeat(instance, listener => {
      panelRequests.add(listener)
      return () => { panelRequests.delete(listener) }
    }))
    const disposeFrameBottom = ctx.reflect.provide('frameBottom', frameBottom)
    const disposeFrameSidebar = ctx.reflect.provide('frameSidebar', frameSidebar)
    const disposeZen = ctx.reflect.provide('zen', zen)
    const disposeZenAttribute = ZenMode.reflect(zen, document.documentElement)
    const zenOn: HostObservable<boolean> = { getSnapshot: zen.on, subscribe: zen.subscribe }
    // Local delta (dshfiles): a client hot reload of this bundle never leaves 'root' without a registration (the
    // renderer would throw and blank the page); see root-handoff.ts.
    const disposeRegistration = registerRootAcrossReloads({
      placeholder: () => ctx.root.slots.register({ name: 'root', priority: ROOT_PLACEHOLDER_PRIORITY }, RootPlaceholder),
      register: () => ctx.slots.register({
      name: 'root',
      locale: 'common',
      children: {
        'sidebar': { kind: 'single', scope: 'root' },
        'main': { kind: 'keyed', scope: 'root' },
        'rightbar': { kind: 'single', scope: 'root' },
        'shell.dock': { kind: 'single', scope: 'root' },
        'shell.main': { kind: 'single', scope: 'root' },
        'shell.beforeMain': { kind: 'list', scope: 'root' },
        'shell.bottom': { kind: 'single', scope: 'root' },
        'shell.overlay': { kind: 'list', scope: 'root' },
        'shell.leading': { kind: 'single', scope: 'root' },
      },
      store,
      inject: (): AppFrameInjected => ({ hooks: { foldedLandscape, zen: zenOn }, leaveZen }),
    }, Frame),
    })
    const disposeShortcut = ctx.shortcuts.register({
      id: 'sidebar.left.toggle' as ShortcutCommandId, label: () => t('toggle'), aliases: ['sidebar', 'toggle left sidebar'],
      defaults: {
        'desktop:macos': { code: 'KeyB', modifiers: ['primary'] },
        'desktop:windows': { code: 'KeyB', modifiers: ['primary'] },
        'desktop:linux': { code: 'KeyB', modifiers: ['primary'] },
        // VS Code's primary+B on the web too; primary+alt+B is the right pane's (workbench.toggleSidePanel).
        'web:macos': { code: 'KeyB', modifiers: ['primary'] },
        'web:windows': { code: 'KeyB', modifiers: ['primary'] },
      },
      regions: ['page', 'editable'], modals: ['sidebar'],
      resolve: ({ modal }) => modal !== null && modal !== 'sidebar'
        ? { status: 'pass' }
        : { status: 'handled', run: () => { layout.toggleSidebar() } },
    })
    const disposePanels = ctx.slots.subscribe('main', retainMainPanels)
    retainMainPanels()
    return () => {
      rightPanel.dispose()
      disposeShortcut()
      disposeFrameWidths()
      layout.dispose()
      disposePanels()
      panelRetention.dispose()
      disposeRegistration()
      disposePanelInfo()
      disposeZenAttribute()
      // provide()'s disposer settles asynchronously; teardown is synchronous fire-and-forget.
      void disposeService()
      void disposeRightPanel()
      void disposeMainSurface()
      void disposeFrameBottom()
      void disposeFrameSidebar()
      void disposeZen()
    }
  }, 'ui-layout: service + root registration')

  // Theme presentation: pure DOM writes from resolved snapshots — initial
  // state through the getter once, then event-driven only; no React path.
  ctx.effect(() => {
    const presenter = new ThemePresenter()
    presenter.apply(ctx.theme.getTheme())
    const off = ctx.on('theme/change', (snapshot) => { presenter.apply(snapshot) })
    return () => {
      off()
      presenter.dispose()
    }
  }, 'ui-layout: theme presenter')
}
