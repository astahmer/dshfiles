import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ListEnd } from '../src/model-effort-picker.js'

describe('the desktop list rests on a row and marks its top edge (picker closing, Y6)', () => {
  const picker = readFileSync(new URL('../src/model-effort-picker.tsx', import.meta.url), 'utf8')

  it('snaps the list to row starts with a mouse too', () => {
    expect(picker).toContain('dshx:[&_[data-slot=scroll-area-viewport]]:snap-y dshx:[&_[data-slot=scroll-area-viewport]]:snap-mandatory')
    // With a mouse the top row rests on the viewport's edge, so none of the row above shows under the fade.
    expect(picker).toContain('dshx:pointer-fine:[&_[data-slot=scroll-area-viewport]]:scroll-pt-0')
    expect(readFileSync(new URL('../src/model-row.tsx', import.meta.url), 'utf8')).toContain("'dshx:snap-start dshx:group/row")
  })

  it('draws a hairline under the search while the list is scrolled', () => {
    expect(picker).toContain('data-model-picker-list-scrolled={listScrolled || undefined}')
    expect(picker).toContain('dshx:border-b dshx:border-transparent dshx:data-[model-picker-list-scrolled]:border-border')
  })

  it('adds just the room that makes the end of the list a row start', () => {
    // Rows every 33 px from 4; a 100 px viewport over 400 px of content ends at 300, between rows at 268 and 301.
    const rowTops = Array.from({ length: 12 }, (_, index) => 4 + index * 33)
    expect(ListEnd.extraRoom({ rowTops, contentHeight: 400, viewportHeight: 100, scrollPaddingTop: 0 })).toBe(1)
    expect(ListEnd.extraRoom({ rowTops, contentHeight: 380, viewportHeight: 100, scrollPaddingTop: 0 })).toBe(21)
    expect(ListEnd.extraRoom({ rowTops, contentHeight: 90, viewportHeight: 100, scrollPaddingTop: 0 })).toBe(0)
  })
})
