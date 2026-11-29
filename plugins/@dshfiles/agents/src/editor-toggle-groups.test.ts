import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@dshfiles/dshx/client', () => ({ useApi: () => ({}) }))

describe('agent editor choice rows (round ten: ToggleGroup, not aria-pressed buttons)', () => {
  it('draws the glyph, delegate and subagent choices as kit toggle groups', () => {
    const form = readFileSync(new URL('agent-editor-form.tsx', import.meta.url), 'utf8')
    expect(form).not.toContain('aria-pressed=')
    expect(form).toContain('aria-label="Glyph suggestions"')
    expect(form.match(/<ToggleGroup\n\s+type="multiple"/gu)?.length).toBe(2)
  })

  it('passes on only the handle a multiple toggle group changed', async () => {
    const { toggledHandle } = await import('./agent-editor-form.js')
    const toggle = vi.fn()
    toggledHandle(['luna'], ['luna', 'sol'], toggle)
    toggledHandle(['luna', 'sol'], ['sol'], toggle)
    expect(toggle.mock.calls).toEqual([['sol'], ['luna']])
  })
})
