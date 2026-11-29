import { describe, expect, it, vi } from 'vitest'
import { CommandMenuLaunch, DraftFileSource } from './native/input/command-menu-launch.ts'
import type { InputTriggerHit } from './native/contract/input.ts'

// Round ten R1: + on an unsent thread opened only the Host command source, which waits for a Host Session forever.

const hit: InputTriggerHit = { trigger: '/', query: '', quoted: false, position: 'leading', span: { start: 0, end: 0, draftRev: 1 } }

describe('the + button (round ten R1)', () => {
  it('opens every / source, and leaves the Host commands out while the thread is an unsent draft', () => {
    const triggers = { toggleSource: vi.fn(), toggleTrigger: vi.fn() }
    CommandMenuLaunch.toggle(triggers, hit, true)
    expect(triggers.toggleTrigger).toHaveBeenLastCalledWith(hit, { exclude: ['command', 'skill'] })
    CommandMenuLaunch.toggle(triggers, hit, false)
    expect(triggers.toggleTrigger).toHaveBeenLastCalledWith(hit, {})
    expect(triggers.toggleSource).not.toHaveBeenCalled()
  })

  it('falls back to the one command source on an input-trigger build without toggleTrigger', () => {
    const triggers = { toggleSource: vi.fn() }
    CommandMenuLaunch.toggle(triggers, hit, true)
    expect(triggers.toggleSource).toHaveBeenCalledWith('command', hit)
  })

  it('reads the menu as open for the trigger launcher and the older source launcher', () => {
    expect(CommandMenuLaunch.isOpen('/')).toBe(true)
    expect(CommandMenuLaunch.isOpen('command')).toBe(true)
    expect(CommandMenuLaunch.isOpen(null)).toBe(false)
    expect(CommandMenuLaunch.isOpen('skills')).toBe(false)
  })
})

describe('the File row of an unsent thread (round ten R1)', () => {
  const make = (local: boolean) => {
    const pick = vi.fn()
    const source = DraftFileSource.create({ local: () => local, canPick: () => true, pick, label: () => 'File', icon: null })
    return { source, pick }
  }

  it('offers File while the thread is a local draft, and nothing once the Host catalog can answer', async () => {
    expect(await make(true).source.candidates({ sessionId: 's' }, { query: '' })).toEqual([{ name: 'file', label: 'File', icon: null }])
    expect(await make(false).source.candidates({ sessionId: 's' }, { query: '' })).toEqual([])
  })

  it('filters by the typed query and opens the file picker on pick, clearing the token', async () => {
    const { source, pick } = make(true)
    expect(await source.candidates({ sessionId: 's' }, { query: 'fi' })).toHaveLength(1)
    expect(await source.candidates({ sessionId: 's' }, { query: 'go' })).toEqual([])
    expect(source.onPick({ candidate: { name: 'file' }, session: { sessionId: 's' } })).toEqual({ text: '' })
    expect(pick).toHaveBeenCalledWith('s')
  })
})
