// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ThreadFindBar, type ThreadFindBarProps } from '../src/native/chat/ThreadFindBar.tsx'
import { en } from '../src/native/locale.ts'

// Vitest runs each package from its root; jsdom gives import.meta.url a non-file scheme here.
const css = readFileSync(join(process.cwd(), 'src/native/chat/ThreadFindBar.module.css'), 'utf8')
const rule = (selector: string): string => {
  const at = css.indexOf(`\n${selector} {`)
  return at < 0 ? '' : css.slice(at + selector.length + 3, css.indexOf('}', at))
}
const LABELS = new Map<string, string>(Object.entries(en))
const t: ThreadFindBarProps['t'] = key => LABELS.get(key) ?? key

afterEach(cleanup)

describe("the Ctrl+F bar's selected filter chip (round 36 Z7)", () => {
  const selected = rule('.filter[data-active]')

  it('is ink, not the indigo kept for Needs you and focus: neutral fill, quiet edge, label at 600', () => {
    expect(selected).not.toBe('')
    expect(selected).not.toMatch(/business-primary|accent|brand/u)
    expect(selected).toContain('background: var(--dsw-alias-interactive-bg-hover-solid);')
    expect(selected).toContain('border-color: var(--dsw-alias-border-l2);')
    expect(selected).toContain('color: var(--dsw-alias-label-primary);')
    expect(selected).toContain('font-weight: 600;')
  })

  it('keeps its width when selected: every chip carries its label for an invisible 600 copy', () => {
    expect(rule('.filter[data-label]::after')).toContain('font-weight: 600;')
    expect(rule('.filter[data-label]::after')).toContain('visibility: hidden;')
    render(
      <ThreadFindBar
        sessionId="session-chip"
        focusRequest={1}
        onClose={() => {}}
        list={() => null}
        anchors={[]}
        rowFor={() => null}
        revealTurn={() => {}}
        readerSeq={() => null}
        t={t}
      />,
    )
    const chips = screen.getByRole('group', { name: t('chat.find.filters') }).querySelectorAll('button')
    expect(chips.length).toBeGreaterThan(1)
    for (const chip of chips) expect(chip.getAttribute('data-label')).toBe(chip.textContent)
  })
})
