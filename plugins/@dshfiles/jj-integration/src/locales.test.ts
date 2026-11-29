import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/** The English strings as written, keyed like the locale: the locale object itself is only readable through the Host. */
const english = (): ReadonlyMap<string, string> => {
  const source = readFileSync(fileURLToPath(new URL('./locales.ts', import.meta.url)), 'utf8')
  const block = source.slice(source.indexOf('const en = {'), source.indexOf('const zh = {'))
  const entries = new Map<string, string>()
  for (const match of block.matchAll(/^ {2}(\w+):\s*\n?\s*'((?:[^'\\]|\\.)*)',$/gmu)) entries.set(match[1] ?? '', match[2] ?? '')
  return entries
}

describe('jj-integration copy', () => {
  it('calls a thread without a project "No project", never a folder (round ten R6 glossary)', () => {
    expect(english().get('noFolder')).toBe('No project')
    const picker = readFileSync(fileURLToPath(new URL('./hero-workspace-picker.tsx', import.meta.url)), 'utf8')
    expect(picker).toContain("label: 'Add project…'")
    expect(picker).not.toContain("'Add folder…'")
  })

  it('gives the empty Workspaces list its next step (round ten)', () => {
    expect(english().get('noThreads')).toContain('ready to land')
    const panel = readFileSync(fileURLToPath(new URL('./panel.tsx', import.meta.url)), 'utf8')
    expect(panel).toMatch(/<EmptyState action=\{\{ label: t\('newThread'\), icon: <PlusIcon aria-hidden \/>, onSelect: startNewThread \}\}/u)
    expect(panel).toContain("const START_NEW_THREAD_EVENT = 'dshfiles:start-new-thread'")
  })

  it('marks the chosen destination and bookmark with the kit menu check, not a small left-high check (round ten)', () => {
    for (const file of ['./destination-bar.tsx', './remote-destination.tsx']) {
      const source = readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8')
      expect(source).toContain('<MenuCheckGlyph />')
      expect(source).not.toMatch(/<CheckIcon\b/u)
      expect(source).toContain('aria-current=')
    }
  })

  it('says thread panel, never side panel, and titles Workspaces with its rail glyph (round ten 10b)', () => {
    expect(english().get('openSidePanel')).toBe('Show thread workspaces in thread panel')
    expect([...english().values()].filter(text => /side panel/iu.test(text))).toEqual([])
    const panel = readFileSync(fileURLToPath(new URL('./panel.tsx', import.meta.url)), 'utf8')
    expect(panel).toContain('mark={<PanelGlyph />}')
    expect(panel).toContain('markTone="land"')
  })

  it('never writes a plural as "(s)"', () => {
    const offenders = [...english()].filter(([, text]) => text.includes('(s)')).map(([key]) => key)
    expect(offenders).toEqual([])
  })

  it('names thread states with the six shared words', () => {
    const strings = english()
    expect(strings.size).toBeGreaterThan(200)
    expect(strings.get('lifecycleRunning')).toBe('Working')
    expect(strings.get('lifecycleWaitingInput')).toBe('Needs you')
    expect(strings.get('lifecycleFinished')).toBe('Done')
    expect(strings.get('completedFilter')).toBe('Done')
    const retired = ['Active', 'Finished', 'Running', 'Completed', 'Waiting for input', 'Lifecycle']
    expect([...strings].filter(([, text]) => retired.includes(text)).map(([key]) => key)).toEqual([])
  })

  it('calls the page by the name its navigation uses', () => {
    expect(english().get('title')).toBe('Workspaces')
  })

  // The merge with upstream 534773f0 added {bookmark} to the Stale group's text while the panel passed only {days}, so
  // the page printed "{bookmark}" literally.
  it('fills every placeholder of a string the Workspaces page interpolates', () => {
    const strings = english()
    const source = readFileSync(fileURLToPath(new URL('./panel.tsx', import.meta.url)), 'utf8')
    const missing: string[] = []
    for (const match of source.matchAll(/\bt\('(\w+)'(?:,\s*\{([^{}]*)\})?\)/gu)) {
      const key = match[1] ?? ''
      const given = new Set(
        (match[2] ?? '')
          .split(',')
          .map(part => part.split(':')[0]?.trim() ?? '')
          .filter(Boolean),
      )
      for (const [, name] of (strings.get(key) ?? '').matchAll(/\{(\w+)\}/gu)) if (!given.has(name ?? '')) missing.push(`${key}: {${name}}`)
    }
    expect(missing).toEqual([])
  })
})
