import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { NO_CHANGES, NO_DESCRIPTION, RevisionWords } from './revision-words.js'

const read = (name: string): string => readFileSync(new URL(name, import.meta.url), 'utf8')

describe('revision words', () => {
  it('says "No description" for an undescribed revision and keeps "No changes" for an empty one (10b)', () => {
    expect(RevisionWords.title({ description: '', empty: true })).toEqual({ text: NO_DESCRIPTION, placeholder: true })
    expect(RevisionWords.title({ description: '\n', empty: false })).toEqual({ text: NO_DESCRIPTION, placeholder: true })
    expect(RevisionWords.title({ description: 'Sample project\nbody', empty: false })).toEqual({ text: 'Sample project', placeholder: false })
    expect(RevisionWords.showsNoChangesNote({ description: 'Bump', empty: true })).toBe(true)
    expect(RevisionWords.showsNoChangesNote({ description: '', empty: true })).toBe(true)
    expect(RevisionWords.showsNoChangesNote({ description: 'Bump', empty: false })).toBe(false)
    expect(NO_CHANGES).toBe('No changes')
  })

  it('keeps change ids out of the rows: Source control puts them in the hover, History shows them on hover only', () => {
    expect(read('source-control-view.tsx')).not.toContain('data-revision-change-id')
    expect(read('client.tsx')).toMatch(/dshx:opacity-0 dshx:transition-opacity dshx:group-hover\/row:opacity-100[^"]*"\s+data-revision-change-id/u)
  })

  it('leaves no jj placeholder, italic parenthesis or "immutable" chip in History and Source control', () => {
    for (const file of ['client.tsx', 'source-control-view.tsx', 'graph-navigation-controls.tsx', 'reference-graph-view.tsx', 'inline-workspace-removal.tsx']) {
      const source = read(file)
      expect(source, file).not.toContain("'(no description)'")
      expect(source, file).not.toContain('>(empty)<')
      expect(source, file).not.toContain("'(empty)'")
      expect(source, file).not.toMatch(/>\s*immutable\s*</u)
    }
    // The change id is faint text, not a chip.
    expect(read('client.tsx')).not.toContain('dshx:rounded-sm dshx:bg-muted-foreground/15 dshx:px-1 dshx:py-px dshx:font-mono dshx:text-2xs')
  })
})
