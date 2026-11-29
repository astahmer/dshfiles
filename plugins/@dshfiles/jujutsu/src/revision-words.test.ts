import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { NO_CHANGES, NO_DESCRIPTION, revisionTitle, showsNoChangesNote } from './revision-words.js'

const read = (name: string): string => readFileSync(new URL(name, import.meta.url), 'utf8')

describe('revision words', () => {
  it('says "No changes" or "No description" in place of jj\'s "(empty) (no description)"', () => {
    expect(revisionTitle({ description: '', empty: true })).toEqual({ text: NO_CHANGES, placeholder: true })
    expect(revisionTitle({ description: '\n', empty: false })).toEqual({ text: NO_DESCRIPTION, placeholder: true })
    expect(revisionTitle({ description: 'Sample project\nbody', empty: false })).toEqual({ text: 'Sample project', placeholder: false })
    expect(showsNoChangesNote({ description: 'Bump', empty: true })).toBe(true)
    expect(showsNoChangesNote({ description: '', empty: true })).toBe(false)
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
