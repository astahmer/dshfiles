import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Whitespace-insensitive: the source is formatted, so an assertion never depends on where a line wraps.
const read = (name: string): string => readFileSync(new URL(name, import.meta.url), 'utf8').replace(/\s+/gu, ' ')
const english = (): string => {
  const source = read('locales.ts')
  return source.slice(source.indexOf('const en = {'), source.indexOf('const zh = {'))
}

describe('Activity page (round ten)', () => {
  const panel = read('panel.tsx')

  it('draws no per-source monogram: every agent row said "AG"', () => {
    expect(panel).not.toContain("session: 'AG'")
    expect(panel).toContain("initials: ''")
    expect(panel).toContain('${HIDE_FEED_TILE}')
    // Attention keeps a visible mark of its own.
    expect(panel).toContain('<StatusGlyph status="failed" decorative')
  })

  it('draws its filters as pressed toggles, so a selected filter shows', () => {
    expect(panel).not.toMatch(/variant=\{sources\.includes\(source\) \? 'secondary' : 'outline'\}/u)
    expect(panel.match(/<Toggle [^>]*variant="quiet" pressed=/gu)?.length).toBe(4)
    // 10b: with no source picked, All sources reads pressed, so some chip always shows the filter's state.
    expect(panel).toContain('pressed={sources.length === 0} onPressedChange={() => setSources([])}')
  })

  it('says what grouping hides under the feed heading, not at the foot of the detail pane', () => {
    expect(panel).toContain("description={detailed ? undefined : t('routineHidden')}")
    expect(panel).not.toContain("dshx:mt-auto dshx:text-xs dshx:text-muted-foreground\">{t('routineHidden')}")
  })

  it('describes the page in plain words on one line', () => {
    expect(english()).not.toContain('jj integration')
    const subtitle = /subtitle: '([^']*)'/u.exec(english())?.[1] ?? ''
    expect(subtitle.length).toBeLessThanOrEqual(72)
  })
})

describe('Activity filter row on a phone (round ten 10b)', () => {
  it('wraps the row and keeps every chip as wide as its label, so no label overlaps a neighbour', async () => {
    const { FILTER_ROW_CLASS, FILTER_CHIP_CLASS } = await import('./panel.js')
    expect(FILTER_ROW_CLASS).toContain('dshx:flex-wrap')
    expect(FILTER_ROW_CLASS).not.toContain('overflow-x-auto')
    expect(FILTER_CHIP_CLASS).toContain('dshx:shrink-0')
    expect(FILTER_CHIP_CLASS).toContain('dshx:whitespace-nowrap')
    const panel = read('panel.tsx')
    expect(panel.match(/<Toggle (?:key=\{source\} )?className=\{FILTER_CHIP_CLASS\}/gu)?.length).toBe(4)
  })

  it("draws its own title glyph, not Processes' list mark", () => {
    expect(read('panel-glyph.tsx')).toContain('ListCollapseIcon')
  })
})
