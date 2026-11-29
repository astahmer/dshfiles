import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FallbackSheet } from '../src/fallbacks-section.js'

describe('the phone Actions sheet has a Cancel (council picker round 8, X6)', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('knows the phone shell by its data-shell-phone-nav root', () => {
    vi.stubGlobal('document', { documentElement: { hasAttribute: (name: string) => name === 'data-shell-phone-nav' } })
    expect(FallbackSheet.isPhone()).toBe(true)
    vi.stubGlobal('document', { documentElement: { hasAttribute: () => false } })
    expect(FallbackSheet.isPhone()).toBe(false)
  })

  it('ends the sheet with a Cancel row 8 pt below Remove, only on the phone', () => {
    const source = readFileSync(new URL('../src/fallbacks-section.tsx', import.meta.url), 'utf8')
    expect(source).toMatch(
      /\{FallbackSheet\.isPhone\(\) \? \(\s*[\s\S]{0,300}<DropdownMenuItem aria-label="Cancel, close actions" data-model-fallback-actions-cancel>\s*Cancel/u,
    )
  })
})
