import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('page title mark (round ten)', () => {
  it('draws its rail glyph before the h1 in the destination tone', () => {
    const page = readFileSync(new URL('secret-catalog-panel.tsx', import.meta.url), 'utf8')
    expect(page).toContain('markTone="settings"')

  })
})
