import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('page title mark (round ten)', () => {
  it('draws its rail glyph before the h1 in the destination tone', () => {
    const page = readFileSync(new URL('hub-panel.tsx', import.meta.url), 'utf8')
    expect(page).toContain('markTone="settings"')
    expect(readFileSync(new URL('plugin-market-page.tsx', import.meta.url), 'utf8')).toContain('mark={<StoreIcon />} markTone="settings"')
    expect(page).toMatch(/<Page\n\s+width="wide"/u)
  })
})
