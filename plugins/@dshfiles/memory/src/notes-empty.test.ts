import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { MemoryCopy } from './memory-copy.js'

const notesTab = readFileSync(new URL('notes-tab.tsx', import.meta.url), 'utf8')

describe('Memory with no notes', () => {
  it('names the next step in the sentence, and a filtered empty list offers Clear filters', () => {
    expect(MemoryCopy.emptyNotes).toContain('Add memory')
    expect(notesTab).toContain('action={{ label: MemoryCopy.clearNoteFilters, onSelect: clearFilters }}')
  })

  it('draws one card as tall as its sentence and no detail pane, so nothing runs under the phone tab bar', () => {
    expect(MemoryCopy.emptyLayout({ loaded: true, hasNotes: false })).toBe('empty')
    expect(MemoryCopy.emptyLayout({ loaded: false, hasNotes: false })).toBe('list')
    expect(MemoryCopy.emptyLayout({ loaded: true, hasNotes: true })).toBe('list')
    expect(notesTab).toContain("{layout === 'empty' ? null : selected === undefined ? (")
    expect(notesTab).toContain("layout === 'empty' ? 'dshx:w-full dshx:flex-none'")
  })

  it('puts the detail hint at the top of its pane, beside the first row, not at mid-height', () => {
    expect(notesTab).not.toContain('dshx:w-80 dshx:shrink-0 dshx:items-center dshx:justify-center')
  })
})
