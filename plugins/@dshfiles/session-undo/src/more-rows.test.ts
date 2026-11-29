import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

// Round 10b: Redo sat with the prompt rows, away from Undo. Undo, Redo and Rewind share the last group; only Undo and
// Rewind are destructive.
it('puts Undo, Redo and Rewind in one turns group, Undo and Rewind destructive', () => {
  const source = readFileSync(new URL('./client.tsx', import.meta.url), 'utf8')
  expect(source).toContain("{ verb: 'undo', label: translate('undo'), order: 10, destructive: true, icon: Undo2Icon }")
  expect(source).toContain("{ verb: 'redo', label: translate('moreRedo'), order: 11, destructive: false, icon: Redo2Icon }")
  expect(source).toContain("{ verb: 'rewind', label: translate('moreRewind'), order: 12, destructive: true, icon: HistoryIcon }")
  expect(source).toContain("group: 'turns',")
})
