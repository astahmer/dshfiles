import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { NARROW_HIDDEN, narrowPaneClasses } from './narrow-panes.js'

const read = (name: string): string => readFileSync(fileURLToPath(new URL(name, import.meta.url)), 'utf8')

describe('Messages on a narrow pane (list → detail)', () => {
  it('shows only the conversation list first', () => {
    expect(narrowPaneClasses('list', false)).toEqual({ list: undefined, conversation: NARROW_HIDDEN, context: NARROW_HIDDEN })
  })

  it('shows the conversation after a pick, and its context only once a message is chosen', () => {
    expect(narrowPaneClasses('conversation', false)).toEqual({ list: NARROW_HIDDEN, conversation: undefined, context: NARROW_HIDDEN })
    expect(narrowPaneClasses('conversation', true).context).toBeUndefined()
  })

  it('wires the panes, a way back, and says "Direct messages" once', () => {
    const panel = read('agent-communication-panel.tsx')
    expect(panel).toContain("setNarrowPane('list')")
    expect(panel).toContain("setNarrowPane('conversation')")
    expect(panel.match(/t\('directMessages'\)/gu)?.length ?? 0).toBeLessThanOrEqual(3)
    expect(panel).toContain("{t('conversations')}")
    // One "Conversations" on screen: the way back says Back (10b).
    expect(panel).not.toContain("t('backToConversations')")
    expect(panel).toContain("{t('back')}")
  })

  it('is master–detail on the full pane, and lays its panes out by their own container', () => {
    const panel = read('agent-communication-panel.tsx')
    expect(panel).toMatch(/<Page\n(?:\s*\/\/[^\n]*\n)*\s*width="full"/u)
    expect(panel).toContain('<div className="dshx:@container dshx:min-w-0">')
  })
})
