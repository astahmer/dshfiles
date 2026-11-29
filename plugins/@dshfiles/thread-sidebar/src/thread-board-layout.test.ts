import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const client = readFileSync(new URL('./client.tsx', import.meta.url), 'utf8')
const locales = readFileSync(new URL('./locales.ts', import.meta.url), 'utf8')
const features = readFileSync(new URL('../dshx.features.json', import.meta.url), 'utf8')

describe('Threads › Board (round ten)', () => {
  it('has one name: its heading says Board, as its tab and the Threads destination do', () => {
    expect(locales).toContain("threadSidebarBoardTitle: 'Board',")
    expect(locales).toContain("threadSidebarBoardViewLabel: 'Board',")
    expect(locales).not.toContain("'Thread board'")
  })

  it('fills the page with its columns instead of stopping them at 24rem', () => {
    const columns = client.slice(client.indexOf('data-thread-board-columns='), client.indexOf('data-thread-board-columns=') + 300)
    expect(columns).toContain('dshx:items-stretch')
    expect(columns).toContain('dshx:flex-1')
    expect(columns).not.toContain('dshx:items-start')
  })

  it('puts the project select chevron after the project name, not at the end of a fixed 224px trigger', () => {
    expect(client).toContain("isBoard ? 'dshx:w-auto dshx:max-w-56 dshx:justify-start dshx:gap-1.5 dshx:text-sm'")
    expect(client).not.toContain("isBoard ? 'dshx:w-56 dshx:text-sm'")
  })

  it('reaches the board from the Threads tab, whatever destination the previous reach left open', () => {
    const reach = features.slice(features.indexOf('"id": "thread-classification"'))
    const steps = reach.slice(reach.indexOf('"reach"'), reach.indexOf(']'))
    expect(steps.indexOf('click tab \\"Threads\\"')).toBeLessThan(steps.indexOf('expect region \\"Threads\\"'))
    expect(steps).toContain('expect region \\"Board\\"')
  })

  it('heads the board with the kit page header and its glyph in the Threads tone, not a bare 16px h1 (round ten 10b)', () => {
    const header = client.slice(client.indexOf('data-thread-board-header=""'), client.indexOf('data-thread-board-toolbar=""'))
    expect(header).toContain('<PageHeader')
    expect(header).toContain('mark={<BoardPanelGlyph size={16} />}')
    expect(header).toContain('markTone="threads"')
    expect(client).not.toContain('<h1 className="dshx:text-base dshx:font-semibold">{props.tSidebar(\'threadSidebarBoardTitle\')}</h1>')
  })
})
