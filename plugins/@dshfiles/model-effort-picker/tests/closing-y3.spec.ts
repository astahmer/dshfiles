import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('the phone Actions sheet Cancel reads as a separate action (picker closing, Y3)', () => {
  const source = readFileSync(new URL('../src/fallbacks-section.tsx', import.meta.url), 'utf8')

  it('puts a 1 px line 8 pt under Remove, then a left-aligned Cancel', () => {
    expect(source).toContain('<DropdownMenuSeparator className="dshx:mx-0 dshx:mt-2 dshx:mb-0" data-model-fallback-actions-line />')
    expect(source).not.toContain('dshx:justify-center dshx:font-medium" data-model-fallback-actions-cancel')
  })

  it('names Cancel for what it does', () => {
    expect(source).toMatch(/aria-label="Cancel, close actions"[\s\S]{0,80}data-model-fallback-actions-cancel/u)
  })
})
