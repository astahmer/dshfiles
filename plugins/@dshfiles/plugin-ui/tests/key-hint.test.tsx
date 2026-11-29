// @vitest-environment jsdom
/**
 * Unslop R7: the shortcut sheet drew `['?', 'Mod+/']` as "? ⌘ /" and the sequence `G T` like a chord. A hint now says
 * "or" between alternatives and "then" between the steps of a sequence, and keeps the keys of one chord together.
 */
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { KeyHint } from '../src/components/ui/kbd.js'

afterEach(cleanup)

const visible = (element: Element): string =>
  [...element.querySelectorAll('[data-slot="kbd"], [data-slot="key-joiner"]')].map(node => node.textContent).join(' ')

describe('KeyHint (unslop R7)', () => {
  it('joins alternatives with a visible "or"', () => {
    const view = render(<KeyHint keys={['?', 'Mod+/']} mac />)
    const hint = view.container.querySelector('[data-slot="key-hint"]')!
    expect(visible(hint)).toBe('? or ⌘ /')
    expect(hint.getAttribute('aria-label')).toBe('? or ⌘/')
  })

  it('joins the steps of a sequence with a visible "then"', () => {
    const view = render(<KeyHint keys="G T" mac />)
    const hint = view.container.querySelector('[data-slot="key-hint"]')!
    expect(visible(hint)).toBe('G then T')
    expect(hint.getAttribute('aria-label')).toBe('G then T')
  })

  it('draws one chord without a joiner, its keys in one group', () => {
    const view = render(<KeyHint keys="Mod+Alt+K" mac />)
    const hint = view.container.querySelector('[data-slot="key-hint"]')!
    expect(hint.querySelectorAll('[data-slot="key-joiner"]')).toHaveLength(0)
    expect(hint.querySelectorAll('[data-slot="kbd-group"]')).toHaveLength(1)
    expect(visible(hint)).toBe('⌘ ⌥ K')
  })

  it('reads a mixed list as alternatives of chords and sequences', () => {
    const view = render(<KeyHint keys={['Mod+K', 'G K']} mac={false} />)
    const hint = view.container.querySelector('[data-slot="key-hint"]')!
    expect(visible(hint)).toBe('Ctrl K or G then K')
  })
})
