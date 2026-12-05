/** Sidebar-owned commands resolved against the currently mounted page. */
import type { Shortcuts, ShortcutBinding, ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import { closeTopModal, modalSelector } from '@deepseek-ai/dsh-client-ui-primitives'
import { observeStandaloneDisplay } from '@dshfiles/dshx/client'
import { handlePwaCloseShortcut } from './pwa-close-shortcut.js'
import type { SidebarRightController } from './service.ts'
import type { SidebarRightTarget } from './focus.ts'
import type {} from './locales.ts'

/** The original per-Session toggle, kept for deployments without Workbench. */
export const SIDEBAR_TOGGLE_ID = 'sidebar.right.toggle'
/**
 * `@dshfiles/workbench`'s "Toggle thread panel" command. While Workbench owns the thread panel it is the only toggle,
 * with this package's chord, so the palette lists one row; both drove the same registered dock actions.
 */
export const THREAD_PANEL_TOGGLE_ID = 'workbench.toggleSidePanel'

/** The toggle a control should name for its shortcut hint: Workbench's while it owns the panel. */
export const toggleShortcutId = (workbench: boolean): string => (workbench ? THREAD_PANEL_TOGGLE_ID : SIDEBAR_TOGGLE_ID)

/** Whether Workbench presents the thread panel, observed so the toggle steps aside while it does. */
export interface WorkbenchModeSource {
  getSnapshot(): boolean
  subscribe(listener: () => void): () => void
}

const nativeMode: WorkbenchModeSource = { getSnapshot: () => false, subscribe: () => () => {} }

/**
 * Register the sidebar commands over the controller used by its visible controls.
 * @param shortcuts - effective-binding registry for this window.
 * @param sidebar - current Session and page owner.
 * @param t - current localized command and unavailable labels.
 * @param closeWindow - private native close operation using the current configuration revision.
 * @param workbenchMode - while true, Workbench's own thread panel command is the toggle and this one is not registered.
 * @returns release callback for the commands.
 */
export function registerSidebarShortcuts(
  shortcuts: Pick<Shortcuts, 'register' | 'runtime' | 'platform'>,
  sidebar: SidebarRightController,
  t: TranslateNS<'sidebarRight'>,
  closeWindow: () => void,
  workbenchMode: WorkbenchModeSource = nativeMode,
): () => void {
  const reason = (kind: 'split' | 'fullscreen', target: SidebarRightTarget): string | null => {
    if (kind === 'split') {
      const block = sidebar.splitBlock(target)
      return block === undefined ? null : t(`command.${block}`)
    }
    if (target.host === 'float') return t('command.float')
    return null
  }
  const registerToggle = (): (() => void) =>
    shortcuts.register({
      id: SIDEBAR_TOGGLE_ID as ShortcutCommandId,
      label: () => t('command.toggle'),
      aliases: ['thread panel', 'right sidebar', 'toggle right panel'],
      defaults: {
        'desktop:macos': { code: 'KeyB', modifiers: ['primary', 'alt'] },
        'desktop:windows': { code: 'KeyB', modifiers: ['primary', 'alt'] },
        'desktop:linux': { code: 'KeyB', modifiers: ['primary', 'alt'] },
        // VS Code's secondary side bar chord on the web too; frame-layout's left toggle took primary+B there.
        'web:macos': { code: 'KeyB', modifiers: ['primary', 'alt'] },
        'web:windows': { code: 'KeyB', modifiers: ['primary', 'alt'] },
      },
      regions: ['page', 'editable', 'terminal'],
      modals: [],
      resolve: () => {
        // The Workbench dock belongs to the window, not a selected Session. Its
        // registered actions are resolved at execution time, including after remount.
        if (sidebar.isWorkbench())
          return {
            status: 'handled',
            run: () => {
              if (sidebar.isWorkbench()) sidebar.toggleExpanded()
            },
          }
        const target = sidebar.commandTarget(null)
        if (target === undefined) return { status: 'blocked', reason: t('command.noSession') }
        return {
          status: 'handled',
          run: () => {
            if (sidebar.isTargetCurrent(target)) sidebar.toggleExpanded()
          },
        }
      },
    })
  // Two commands toggling one panel listed twice in the palette and fought over one chord: register this one only
  // while Workbench does not own the panel.
  let releaseToggle: (() => void) | undefined
  const syncToggle = (): void => {
    if (workbenchMode.getSnapshot()) {
      releaseToggle?.()
      releaseToggle = undefined
    } else releaseToggle ??= registerToggle()
  }
  syncToggle()
  const disposers = [
    workbenchMode.subscribe(syncToggle),
    () => {
      releaseToggle?.()
      releaseToggle = undefined
    },
  ]
  for (const kind of ['split', 'fullscreen'] as const) {
    const binding: ShortcutBinding = kind === 'split' ? { code: 'Backslash', modifiers: ['primary'] } : { code: 'Enter', modifiers: ['primary', 'alt'] }
    disposers.push(
      shortcuts.register({
        id: (kind === 'split' ? 'pane.split' : 'pane.fullscreen.toggle') as ShortcutCommandId,
        label: () => t(kind === 'split' ? 'dock.splitPane' : 'command.fullscreen'),
        aliases: [kind, 'panel'],
        defaults: { 'desktop:macos': binding, 'desktop:windows': binding, 'desktop:linux': binding, 'web:macos': binding, 'web:windows': binding },
        regions: ['page', 'editable', 'terminal'],
        modals: [],
        resolve: ({ target: element }) => {
          const target = sidebar.focusedTarget(element)
          if (target === undefined) return { status: 'blocked', reason: t('command.noFocus') }
          const unavailable = reason(kind, target)
          if (unavailable !== null) return { status: 'blocked', reason: unavailable }
          return {
            status: 'handled',
            run: () => {
              if (!sidebar.isTargetCurrent(target)) return
              if (kind === 'split') sidebar.split(target.paneId)
              else sidebar.toggleFullscreen(target)
            },
          }
        },
      }),
    )
  }
  const resolveClose = (element: Element | null, modal: string | null) => {
    if (modal !== null) return { status: 'handled' as const, run: () => { closeTopModal(document) } }
    const target = sidebar.focusedTarget(element)
    if (target === undefined || !sidebar.canCloseTarget(target)) return { status: 'pass' as const }
    return { status: 'handled' as const, run: () => { sidebar.closeTarget(target) } }
  }
  if (shortcuts.runtime === 'web') {
    const display = observeStandaloneDisplay(window)
    const onKeyDown = (event: KeyboardEvent): void => handlePwaCloseShortcut({
      event,
      standalone: display.matches(),
      mac: shortcuts.platform === 'macos',
      close: () => {
        const element = event.composedPath().find(value => value instanceof Element) ?? document.activeElement
        const modal = document.querySelector(modalSelector) === null ? null : 'other'
        const result = resolveClose(element, modal)
        if (result.status !== 'handled') return false
        result.run()
        return true
      },
    })
    window.addEventListener('keydown', onKeyDown, true)
    disposers.push(() => { window.removeEventListener('keydown', onKeyDown, true); display.dispose() })
  }
  for (const kind of ['close', 'refresh'] as const) {
    const desktop: ShortcutBinding = { code: kind === 'close' ? 'KeyW' : 'KeyR', modifiers: ['primary'] }
    const web: ShortcutBinding = { ...desktop, modifiers: ['primary', 'alt'] }
    disposers.push(
      shortcuts.register({
        id: `page.${kind}` as ShortcutCommandId,
        label: () => t(`command.${kind}`),
        aliases: [kind, 'page'],
        defaults: {
          'desktop:macos': desktop,
          'desktop:windows': desktop,
          'desktop:linux': desktop,
          'web:windows': web,
          ...(kind === 'close' && { 'web:macos': web }),
        },
        regions: ['page', 'editable', 'terminal'],
        modals: kind === 'close' ? ['settings', 'shortcuts', 'other'] : [],
        resolve: ({ target: element, source, modal }) => {
          if (kind === 'close' && modal !== null) return resolveClose(element, modal)
          const target = sidebar.focusedTarget(element)
          if (target === undefined && (source === 'iframe' || element?.closest('[data-sidebar-right-session]'))) {
            return { status: 'blocked', reason: t('command.stale') }
          }
          if (kind === 'refresh') {
            const refresh = target?.occurrence?.commands.refresh
            if (target === undefined || refresh === undefined) return { status: 'blocked', reason: t('command.noRefresh') }
            return {
              status: 'handled',
              run: () => {
                if (sidebar.isTargetCurrent(target) && target.occurrence?.commands.refresh === refresh) refresh()
              },
            }
          }
          if (target !== undefined && sidebar.canCloseTarget(target)) {
            return {
              status: 'handled',
              run: () => {
                sidebar.closeTarget(target)
              },
            }
          }
          if (shortcuts.runtime !== 'desktop') return { status: 'blocked', reason: t('command.noFocus') }
          return {
            status: 'handled',
            run: () => {
              if (target === undefined || sidebar.isTargetCurrent(target)) closeWindow()
            },
          }
        },
      }),
    )
  }
  return () => {
    for (const dispose of disposers.reverse()) dispose()
  }
}
