import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (name: string): string => readFileSync(new URL(name, import.meta.url), 'utf8')

describe('one tab rule (round ten)', () => {
  it('draws the kit tabs as they are: no local height, fill or text size, underline past four views', () => {
    for (const file of ['memory-reference-preview.tsx', 'threads-tab.tsx']) {
      const source = read(file)
      expect(source, file).not.toMatch(/<TabsList[^>]*dshx:(?:h-7|h-8|bg-muted)/u)
      expect(source, file).not.toMatch(/<TabsTrigger[^>]*className=/u)
    }
    expect(read('threads-tab.tsx')).toContain('<TabsList variant="line" aria-label="Thread detail views"')
  })
})
