import { describe, expect, it } from 'vitest'
import type { AccountKind } from './api.js'
import { AccountConnectionHomeCopy } from './account-connection-home-copy.js'

describe('CLI home field copy', () => {
  it.each([
    ['codex', 'Shared Codex home', 'Shared state; custom homes need a separate auth overlay.'],
    ['antigravity', 'HOME for agy', 'Home whose .gemini folder holds this Google login. Empty uses your own; give each extra Google account its own folder.'],
    ['mistral', 'VIBE_HOME', 'Vibe profile folder holding the `vibe --setup` login. Empty uses ~/.vibe.'],
    ['vibe', 'VIBE_HOME', 'Vibe profile folder holding the `vibe --setup` login. Empty uses ~/.vibe.'],
  ] as const)('preserves the paired label and description for %s', (kind, label, description) => {
    expect(AccountConnectionHomeCopy.forKind(kind)).toEqual({ label, description })
  })

  const fallbackKinds: readonly AccountKind[] = ['claude', 'opencode-go', 'commandcode', 'github-copilot', 'cursor']
  it.each(fallbackKinds)('preserves the Claude fallback for %s', kind => {
    expect(AccountConnectionHomeCopy.forKind(kind)).toEqual({
      label: 'CLAUDE_CONFIG_DIR',
      description: 'Directory containing your Claude Code login.',
    })
  })
})
