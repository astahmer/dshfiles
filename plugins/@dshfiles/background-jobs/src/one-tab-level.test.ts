import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (name: string): string => readFileSync(new URL(name, import.meta.url), 'utf8')

describe('Processes draws one level of tabs (round ten 10b)', () => {
  it('shows its sections as underline tabs and the scope as a quiet filter, not two segmented rows', () => {
    expect(read('processes-page.tsx')).toContain("variant: 'underline'")
    expect(read('panel.tsx')).toMatch(/<ToggleGroup\n\s+aria-label=\{t\('scopeAll'\)\}\n\s+size="sm"\n\s+variant="quiet"/u)
  })
})
