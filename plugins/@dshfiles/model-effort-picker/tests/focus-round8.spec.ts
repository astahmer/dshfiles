import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const source = (name: string): string => readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8')

describe('focus (council picker round 8, X4)', () => {
  it('rings a focused fallback route, as the menu items are ringed', () => {
    expect(source('fallbacks-section.tsx')).toContain(
      'dshx:focus:outline-2 dshx:focus:-outline-offset-2 dshx:focus:outline-solid dshx:focus:outline-(--dsw-alias-state-business-primary)',
    )
  })

  it("names the details' focus target by the details title", () => {
    expect(source('model-effort-picker.tsx')).toMatch(/role="group"\s+aria-labelledby=\{several \? undefined : detailsTitleId\}/u)
    expect(source('model-details.tsx')).toMatch(/data-model-picker-current\s+id=\{props\.titleId\}/u)
  })
})
