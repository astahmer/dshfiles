import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('Agents welcome', () => {
  it('draws one New agent: the page header action, not a second button in the welcome', () => {
    const panel = readFileSync(new URL('agents-panel.tsx', import.meta.url), 'utf8')
    expect(panel).not.toContain("<EmptyState action={{ label: 'New agent'")
    expect(panel).toContain('use New agent')
  })
})
