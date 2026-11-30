import type { AccountKind } from './api.js'

/** Keep the CLI home's label and explanation paired for each account kind. */
export class AccountConnectionHomeCopy {
  static forKind(kind: AccountKind) {
    switch (kind) {
      case 'codex':
        return { label: 'Shared Codex home', description: 'Shared state; custom homes need a separate auth overlay.' }
      case 'antigravity':
        return {
          label: 'HOME for agy',
          description: 'Home whose .gemini folder holds this Google login. Empty uses your own; give each extra Google account its own folder.',
        }
      case 'mistral':
      case 'vibe':
        return { label: 'VIBE_HOME', description: 'Vibe profile folder holding the `vibe --setup` login. Empty uses ~/.vibe.' }
      default:
        return { label: 'CLAUDE_CONFIG_DIR', description: 'Directory containing your Claude Code login.' }
    }
  }
}
