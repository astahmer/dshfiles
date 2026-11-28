import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8')
const view = read('../src/native/chat/ChatView.module.css')
/** The declarations of the rule whose selector is exactly `selector`. */
const rule = (selector: string): string => {
  const at = view.indexOf(`\n${selector} {`)
  return at < 0 ? '' : view.slice(at + selector.length + 3, view.indexOf('}', at))
}
const px = (declarations: string, property: string): number => Number(new RegExp(`${property}: (-?\\d+)px;`, 'u').exec(declarations)?.[1] ?? Number.NaN)

describe('the row a Ctrl+F hit landed on (round 36 Z2)', () => {
  const mark = rule('.column [data-chat-focus]')

  it('is marked like a text match, not like focus: no outline', () => {
    expect(mark).not.toBe('')
    expect(mark).not.toContain('outline')
  })

  it("takes the matches' shallow accent wash, a 2px leading rule and the medium radius", () => {
    expect(mark).toContain('background-color: var(--dshx-tone-accent-bg, var(--dsw-alias-interactive-bg-hover-solid));')
    expect(mark).toContain('box-shadow: inset 2px 0 0 var(--dsw-alias-state-business-primary);')
    expect(mark).toContain('border-radius: var(--dsw-radius-md);')
  })

  it('insets a transcript row\'s text at least 8px from the mark, without moving it', () => {
    const row = rule('.column .flowItem[data-chat-focus]')
    expect(px(row, 'padding-inline')).toBeGreaterThanOrEqual(8)
    expect(px(row, 'margin-inline')).toBe(-px(row, 'padding-inline'))
  })

  it("keeps the mark inside a folded group's clipping body", () => {
    const inBody = rule('.column :global([data-step-process-body]) .flowItem[data-chat-focus]')
    expect(inBody).toContain('margin-inline: 0;')
  })

  it("keeps upstream's timing: the mark leaves after 2 s", () => {
    expect(read('../src/native/chat/find-reveal.ts')).toContain('setTimeout(() => element.removeAttribute(CHAT_FOCUS_ATTRIBUTE), 2_000)')
  })
})
