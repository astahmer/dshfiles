import {
  type ShortcutDefinition,
  bindingIssue,
  isWebBindingAllowed,
  normalizeBinding,
  resolveShortcutDefault,
} from '@deepseek-ai/dsh-client-shortcuts/protocol'
import { describe, expect, it } from 'vitest'
import { SIDEBAR_LEFT_TOGGLE_DEFAULTS } from './sidebar-shortcut.js'

const definition: ShortcutDefinition = {
  id: 'sidebar.left.toggle' as ShortcutDefinition['id'],
  defaults: SIDEBAR_LEFT_TOGGLE_DEFAULTS,
}

describe('sidebar.left.toggle defaults', () => {
  // Mirrors ShortcutRegistry.register: one rejected default throws and frame-layout never registers 'root'.
  it.each(['macos', 'windows', 'linux'] as const)('passes the Host registration checks on %s', platform => {
    for (const runtime of ['desktop', 'web'] as const) {
      const candidate = resolveShortcutDefault(definition, runtime, platform)
      if (candidate === undefined) continue
      const binding = normalizeBinding(candidate, platform)
      if (runtime === 'web') expect(isWebBindingAllowed(binding, platform)).toBe(true)
      expect(bindingIssue(binding, runtime, platform)).toBeNull()
    }
  })
})
