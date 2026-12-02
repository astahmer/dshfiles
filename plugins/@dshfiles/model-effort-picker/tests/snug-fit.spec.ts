import { describe, expect, it } from 'vitest'
import { SnugFit, type SnugFitPage } from '../src/snug-fit.js'

// 2026-12-01: opening the picker on a long thread blocked 6–17 s. Every row released, read and capped its own head, and
// measured one character at a time in a ruler on the page, so each step laid out the page again (~100 ms each).
describe('the picker fits every cut head in one pass', () => {
  type Head = { readonly name: string; readonly room: number }
  type Font = { readonly key: string }

  const recordingPage = (): { readonly page: SnugFitPage<Head, Font>; readonly log: string[]; readonly caps: Map<string, number | undefined> } => {
    const log: string[] = []
    const caps = new Map<string, number | undefined>()
    let dirty = false
    const page: SnugFitPage<Head, Font> = {
      release: head => {
        dirty = true
        log.push(`release ${head.name}`)
      },
      read: head => {
        log.push(dirty ? `layout+read ${head.name}` : `read ${head.name}`)
        dirty = false
        return { room: head.room, text: head.name, font: { key: '450 14px Inter' } }
      },
      measure: (_font, text) => {
        log.push('measure')
        return text.length * 7
      },
      cap: (head, width) => {
        dirty = true
        caps.set(head.name, width)
        log.push(`cap ${head.name}`)
      },
    }
    return { page, log, caps }
  }

  const heads: readonly Head[] = [
    { name: 'claude-opus-4-1-20250805-thinking', room: 120 },
    { name: 'gemini-2.5-pro-preview-06-05', room: 120 },
    { name: 'gpt-5.1-codex-max-high', room: 400 },
  ]

  it('lays out the page once for all rows: every release, then every read, then every cap', () => {
    const { page, log } = recordingPage()
    SnugFit.run(heads, page)
    expect(log.filter(entry => entry.startsWith('layout+read'))).toEqual(['layout+read claude-opus-4-1-20250805-thinking'])
    const phase = (entry: string): number => ['release', 'layout+read', 'read', 'measure', 'cap'].findIndex(name => entry.startsWith(name))
    const phases = log.map(phase).map(index => (index === 2 ? 1 : index))
    expect(phases).toEqual([...phases].sort((a, b) => a - b))
  })

  it('caps the cut heads and leaves the one that fits', () => {
    const { page, caps } = recordingPage()
    SnugFit.run(heads, page)
    // 120 px holds 16 characters and the ellipsis (119 px), plus 1 px of slack.
    expect(caps.get('claude-opus-4-1-20250805-thinking')).toBe(120)
    expect(caps.get('gemini-2.5-pro-preview-06-05')).toBe(120)
    expect(caps.get('gpt-5.1-codex-max-high')).toBeUndefined()
  })

  it('refits only a box whose width changed, not the observer first delivery', () => {
    const row = {}
    const name = {}
    const last = new WeakMap<object, number>()
    expect(
      SnugFit.resized(
        [
          { target: row, width: 300 },
          { target: name, width: 180 },
        ],
        last,
      ),
    ).toEqual([])
    expect(
      SnugFit.resized(
        [
          { target: row, width: 300 },
          { target: name, width: 150 },
        ],
        last,
      ),
    ).toEqual([name])
  })
})
