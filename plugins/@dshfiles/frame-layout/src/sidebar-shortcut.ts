import type { ShortcutDefinition } from '@deepseek-ai/dsh-client-shortcuts/protocol'

/**
 * Host defaults for `sidebar.left.toggle`. The Host admits a Web default only from a short list
 * (`isWebBindingAllowed`): bare primary+B is not on it, and one inadmissible default throws in
 * `register`, which stops frame-layout's setup before it registers 'root' and blanks the app.
 * On the Web the shortcuts plugin's own Mod+B command toggles the sidebar, and primary+alt+B
 * belongs to the right pane (sidebar-right), so the Web profiles stay unbound here.
 */
export const SIDEBAR_LEFT_TOGGLE_DEFAULTS: ShortcutDefinition['defaults'] = {
  'desktop:macos': { code: 'KeyB', modifiers: ['primary'] },
  'desktop:windows': { code: 'KeyB', modifiers: ['primary'] },
  'desktop:linux': { code: 'KeyB', modifiers: ['primary'] },
}
