import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { BOARD_LAYOUT, isDefaultBoardColumns } from './board-layout.js'

const boardView = readFileSync(new URL('board-view.tsx', import.meta.url), 'utf8')

describe('Backlog board on a narrow pane', () => {
  it('snaps whole columns sideways below 42rem instead of squeezing five into the pane', () => {
    expect(BOARD_LAYOUT.columns).toContain('dshx:@max-pane-compact:snap-x')
    expect(BOARD_LAYOUT.columns).toContain('dshx:@max-pane-compact:overflow-x-auto')
    expect(BOARD_LAYOUT.column).toContain('dshx:@max-pane-compact:snap-start')
    expect(BOARD_LAYOUT.column).toContain('dshx:@max-pane-compact:flex-none')
    // Less than the pane, so the next column's edge shows as the scroll hint.
    expect(BOARD_LAYOUT.column).toContain('dshx:@max-pane-narrow:w-[88%]')
    expect(boardView).toContain("'dshx:@container dshx:flex dshx:h-full")
    expect(boardView).toContain('BOARD_LAYOUT.columns')
    expect(boardView).toContain('BOARD_LAYOUT.column,')
  })

  it('keeps the column title and its + button: the title truncates, the glyph and + never shrink', () => {
    expect(boardView).toContain('dshx:min-w-0 dshx:truncate dshx:text-sm dshx:font-semibold')
    expect(boardView).toContain('dshx:ml-auto dshx:shrink-0 dshx:text-muted-foreground dshx:pointer-coarse:size-11')
  })
})

describe('Board columns menu', () => {
  it('centres each check on its label line and draws touch-sized arrows that clearly read disabled', () => {
    expect(BOARD_LAYOUT.columnToggle).toContain('dshx:[&>span:first-child]:top-1/2')
    expect(BOARD_LAYOUT.moveButton).toContain('dshx:pointer-coarse:size-11')
    expect(BOARD_LAYOUT.moveButton).toContain('dshx:disabled:opacity-25')
    expect(boardView).not.toMatch(/size="icon-xs"\s+aria-label=\{`Move/u)
    expect(boardView).toContain('>Order</span>')
  })

  it('offers Reset columns, which has nothing to do on the default columns', () => {
    expect(boardView).toContain('Reset columns')
    expect(isDefaultBoardColumns({ order: ['inbox', 'todo', 'doing', 'done', 'dropped'], hidden: [] })).toBe(true)
    expect(isDefaultBoardColumns({ order: ['todo', 'inbox', 'doing', 'done', 'dropped'], hidden: [] })).toBe(false)
    expect(isDefaultBoardColumns({ order: ['inbox', 'todo', 'doing', 'done', 'dropped'], hidden: ['dropped'] })).toBe(false)
  })
})
