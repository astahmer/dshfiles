import type { ShortcutBinding, ShortcutCommand, ShortcutCommandId, Shortcuts } from '@deepseek-ai/dsh-client-shortcuts/client'

/** Thread-sidebar's phone bar runs this id to open the thread panel sheet, so it stays the command's identity. */
export const THREAD_PANEL_TOGGLE_ID = 'workbench.toggleSidePanel'
/**
 * sidebar-right's original toggle (`sidebar-right/src/native/client/shortcuts.ts`). It drove the same registered dock
 * actions, so the palette listed two rows for one panel. While Workbench owns the panel sidebar-right registers no
 * toggle; this command takes its chord, and the binding a user stored under it.
 */
export const LEGACY_TOGGLE_ID = 'sidebar.right.toggle'

const desktop: ShortcutBinding = { code: 'KeyB', modifiers: ['primary', 'alt'] }
// The original toggle's web chord: primary+shift+B.
const web: ShortcutBinding = { code: 'KeyB', modifiers: ['primary', 'shift'] }

/** The original toggle's chord, profile for profile. */
export const THREAD_PANEL_TOGGLE_DEFAULTS: ShortcutCommand['defaults'] = {
  'desktop:macos': desktop,
  'desktop:windows': desktop,
  'desktop:linux': desktop,
  'web:macos': web,
  'web:windows': web,
}

/** "Toggle thread panel": the one command that shows or hides the thread panel while Workbench owns it. */
export const threadPanelCommand = (input: { readonly id: ShortcutCommandId; readonly label: () => string; readonly toggle: () => void }): ShortcutCommand => ({
  id: input.id,
  label: input.label,
  // The names this panel had: a search for any of them still finds it.
  aliases: ['thread panel', 'right sidebar', 'right pane', 'side panel', 'dock', 'workbench', 'panels'],
  defaults: THREAD_PANEL_TOGGLE_DEFAULTS,
  regions: ['page', 'editable', 'terminal'],
  modals: [],
  resolve: () => ({ status: 'handled', run: input.toggle }),
})

/**
 * Carry a binding the user stored for the original toggle over to this command, once, on the current device profile
 * only (edits are profile-local). The old override is left in place: a deployment without Workbench still reads it.
 * Nothing happens when the user never changed the old binding or already set this one.
 */
export const migrateLegacyToggleBinding = (
  shortcuts: Pick<Shortcuts, 'config' | 'edit' | 'runtime' | 'platform'>,
  id: ShortcutCommandId,
): (() => void) => {
  let settled = false
  let pending = false
  const attempt = (): void => {
    if (settled || pending) return
    const snapshot = shortcuts.config.getSnapshot()
    if (snapshot.status !== 'ready') return
    const overrides = snapshot.document.profiles[`${shortcuts.runtime}:${shortcuts.platform}`]
    if (overrides === undefined || !Object.hasOwn(overrides, LEGACY_TOGGLE_ID) || Object.hasOwn(overrides, id)) {
      settled = true
      return
    }
    pending = true
    void shortcuts
      .edit({ type: 'set', id, binding: overrides[LEGACY_TOGGLE_ID] ?? null }, snapshot.revision)
      .then(result => {
        // A stale revision retries on the next accepted configuration; any other outcome is final.
        settled = result.status !== 'stale'
      })
      .catch((error: unknown) => {
        settled = true
        console.warn('workbench: could not carry the thread panel shortcut over from the old toggle; rebind it in Settings › Shortcuts', error)
      })
      .finally(() => {
        pending = false
      })
  }
  const unsubscribe = shortcuts.config.subscribe(attempt)
  attempt()
  return unsubscribe
}
