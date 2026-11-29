import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('choice rows (round ten: ToggleGroup, not aria-pressed buttons)', () => {
  it('draws the list/grid switch as a kit ToggleGroup', () => {
    const source = readFileSync(new URL('notes-tab.tsx', import.meta.url), 'utf8')
    expect(source).toContain('aria-label="Notes layout"')
    expect(source).not.toMatch(/aria-pressed=\{view === 'list'\}/u)
  })
})
