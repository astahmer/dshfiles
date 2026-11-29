// @vitest-environment jsdom
/**
 * One selected-item mark (unslop round ten): menus marked a choice four ways (check right in the model picker, check
 * left in filter presets, a pill plus a check, a dot in File access). Kit radio items, checkbox items, select options
 * and combobox options now draw one 16px `control-on` check on the trailing edge, centred on the row (a check 3px
 * above the label line was the Board columns finding), with its seat reserved so a label never moves.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../src/components/ui/dropdown-menu.js'

afterEach(cleanup)

const classes = (element: Element | null | undefined): readonly string[] => element?.getAttribute('class')?.split(/\s+/u) ?? []

const expectTrailingCentredCheck = (item: Element): void => {
  const seat = item.querySelector('[data-slot$="-item-indicator"]')
  expect(seat).not.toBeNull()
  // Trailing: the seat follows the label and sits on the row's end edge.
  expect(item.lastElementChild).toBe(seat)
  expect(classes(seat)).toEqual(expect.arrayContaining(['dshx:absolute', 'dshx:right-2', 'dshx:top-1/2', 'dshx:-translate-y-1/2', 'dshx:size-4']))
  expect(classes(seat)).not.toContain('dshx:left-2')
  // The indicator is a flex box: an inline glyph sat on the line box's baseline, above the label's centre.
  expect(classes(seat?.firstElementChild)).toContain('dshx:flex')
  const glyph = seat?.querySelector('svg')
  expect(glyph?.getAttribute('data-slot')).toBe('menu-check')
  expect(classes(glyph)).toContain('dshx:text-control-on')
  // The seat is reserved on the end, and the label starts on the plain item's edge.
  expect(classes(item)).toEqual(expect.arrayContaining(['dshx:pr-8', 'dshx:pl-2']))
  expect(classes(item)).not.toContain('dshx:pl-8')
}

describe('one selected-item mark', () => {
  it('draws the same trailing, centred check on a radio item and a checkbox item', async () => {
    render(
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger>Open</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuRadioGroup value="can-edit">
            <DropdownMenuRadioItem value="read-only">Read only</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="can-edit">Can edit</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuCheckboxItem checked>Show done</DropdownMenuCheckboxItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    )
    const radio = await screen.findByRole('menuitemradio', { name: 'Can edit' })
    expectTrailingCentredCheck(radio)
    // No dot: a single choice is the check, like every other menu.
    expect(radio.querySelector('.lucide-circle')).toBeNull()
    expectTrailingCentredCheck(screen.getByRole('menuitemcheckbox', { name: 'Show done' }))
    // The unchecked row keeps its seat but draws no glyph.
    const unchecked = screen.getByRole('menuitemradio', { name: 'Read only' })
    expect(unchecked.querySelector('[data-slot$="-item-indicator"]')).not.toBeNull()
    expect(unchecked.querySelector('svg')).toBeNull()
  })

  it('uses the one mark in context menus, select options and combobox options', () => {
    const source = (file: string): string => readFileSync(join(process.cwd(), 'src/components/ui', file), 'utf8')
    for (const file of ['context-menu.tsx', 'select.tsx', 'dropdown-menu.tsx']) {
      const text = source(file)
      expect(text).toContain('MENU_CHECK_SEAT_CLASS')
      expect(text).toContain('<MenuCheckGlyph />')
      expect(text).not.toContain('CircleIcon')
      expect(text).not.toContain('dshx:absolute dshx:left-2')
    }
    expect(source('combobox.tsx')).toContain('<MenuCheckGlyph />')
  })
})
