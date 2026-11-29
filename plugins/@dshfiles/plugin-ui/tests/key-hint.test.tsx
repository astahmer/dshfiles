// @vitest-environment jsdom
/**
 * Unslop R7: the shortcut sheet drew `['?', 'Mod+/']` as "? ⌘ /" and the sequence `G T` like a chord. A hint now says
 * "or" between alternatives and "then" between the steps of a sequence, and keeps the keys of one chord together.
 */
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { CommandShortcut } from '../src/components/ui/command.js'
import { ContextMenuShortcut } from '../src/components/ui/context-menu.js'
import { DropdownMenuShortcut } from '../src/components/ui/dropdown-menu.js'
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

  it('is the one form in every kit shortcut slot, for `keys` and for a plain string child', () => {
    const view = render(
      <>
        <DropdownMenuShortcut data-testid="dropdown">1</DropdownMenuShortcut>
        <ContextMenuShortcut data-testid="context">G T</ContextMenuShortcut>
        <CommandShortcut data-testid="command" keys={['?', 'Mod+/']} />
      </>,
    )
    expect(view.getByTestId('dropdown').getAttribute('data-slot')).toBe('dropdown-menu-shortcut')
    expect(view.getByTestId('dropdown').querySelectorAll('[data-slot="kbd"]')).toHaveLength(1)
    expect(view.getByTestId('context').getAttribute('aria-label')).toBe('G then T')
    expect(view.getByTestId('command').getAttribute('data-slot')).toBe('command-shortcut')
    expect(view.getByTestId('command').getAttribute('aria-label')).toMatch(/^\? or /u)
  })

  it('reads a mixed list as alternatives of chords and sequences', () => {
    const view = render(<KeyHint keys={['Mod+K', 'G K']} mac={false} />)
    const hint = view.container.querySelector('[data-slot="key-hint"]')!
    expect(visible(hint)).toBe('Ctrl K or G then K')
  })
})
