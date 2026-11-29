import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('choice rows (round ten: ToggleGroup, not aria-pressed buttons)', () => {
  it('draws the message intent as a kit ToggleGroup', () => {
    const source = readFileSync(new URL('agent-communication-panel.tsx', import.meta.url), 'utf8')
    expect(source).toContain('<ToggleGroupItem value="notice">')
    expect(source).not.toMatch(/aria-pressed=\{draftIntent/u)
  })
})
