// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ActivityPill } from '../src/native/chat/StatsPills.tsx'
import { aboveComposerCard } from '../src/native/chat/stat-dialog-placement.ts'
import { EMPTY_CHAT_SNAPSHOT } from '../src/native/contract/snapshot.ts'
import { en } from '../src/native/locale.ts'

// The package index pulls icon sets this plugin does not install; the real Tooltip is all this test needs.
vi.mock('@deepseek-ai/dsh-client-ui-primitives', async () => ({
  Tooltip: (await import('@deepseek-ai/dsh-client-ui-primitives/src/Tooltip.tsx')).Tooltip,
  useDismissOnOutsidePointer: () => undefined,
}))

globalThis.ResizeObserver ??= class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

afterEach(cleanup)

// Unslop round ten: the thread statistics popover covered the model chip and Send, repeated the pill's
// "1 turn · 2 steps" in its heading, and read "0 tok/s" for a turn that only ran a tool.

const messages = new Map<string, string>(Object.entries(en))
type Props = Parameters<typeof ActivityPill>[0]

const pill = (stats: Record<string, number>): Props => ({
  useChat: select => select(EMPTY_CHAT_SNAPSHOT),
  // SAFETY: the pill reads only the sessionStats projection, without a selector, so this one-key answer covers every call.
  useProjection: ((key: string) => (key === 'sessionStats' ? stats : undefined)) as Props['useProjection'],
  usePerformanceUsage: select => select('detailed'),
  t: (key, params) => (messages.get(key) ?? key).replace(/\{(\w+)\}/gu, (_match, name: string) => String(params?.[name] ?? '')),
})

const toolOnly = { turns: 1, steps: 2, llmMs: 264, toolMs: 3100, ttftMs: 127, ttftSteps: 1, decodeMs: 40, decodeTokens: 0 }

describe('thread statistics popover (round ten)', () => {
  it('shows no tokens-per-second row when no tokens streamed', () => {
    render(<ActivityPill {...pill(toolOnly)} />)
    fireEvent.click(screen.getByRole('button', { name: '1 turn · 2 steps' }))
    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).not.toContain('tok/s')
    expect(dialog.textContent).toContain(en['stats.dialog.toolTime'])
  })

  it("does not repeat the pill's counts in its heading", () => {
    render(<ActivityPill {...pill(toolOnly)} />)
    fireEvent.click(screen.getByRole('button', { name: '1 turn · 2 steps' }))
    expect(screen.getByRole('dialog').textContent).not.toContain('1 turn')
  })

  it('opens above the composer card, not above the pill under it', () => {
    document.body.innerHTML = '<div><div data-composer-card></div><div data-composer-dock><span id="pill"></span></div></div>'
    const card = document.querySelector('[data-composer-card]')
    if (card === null) throw new Error('missing card')
    card.getBoundingClientRect = () => new DOMRect(0, 700, 0, 0)
    expect(aboveComposerCard(document.getElementById('pill'), 900)).toBe(208)
    expect(aboveComposerCard(document.createElement('span'), 900)).toBeNull()
  })
})
