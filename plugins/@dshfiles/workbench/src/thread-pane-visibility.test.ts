import * as Schema from 'effect/Schema'
import { describe, expect, it, vi } from 'vitest'
import { createStoredValue } from '@dshfiles/plugin-ui/hooks/stored-value'
import { createDockPaneActions } from './right-panel-mode.js'
import { createThreadPaneVisibility } from './thread-pane-visibility.js'
import { THREAD_PANEL_TOGGLE_DEFAULTS } from './thread-panel-command.js'

const memoryStorage = () => {
  const values = new Map<string, string>()
  return () => ({
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value)
    },
    removeItem: (key: string) => {
      values.delete(key)
    },
  })
}

const fixture = (options: { readonly limit?: number } = {}) => {
  const storage = memoryStorage()
  let current: string | undefined = 'session-a'
  const threadListeners = new Set<() => void>()
  const thread = {
    getSnapshot: () => current,
    subscribe: (listener: () => void) => {
      threadListeners.add(listener)
      return () => threadListeners.delete(listener)
    },
  }
  const show = (next: string | undefined): void => {
    current = next
    for (const listener of threadListeners) listener()
  }
  const stores = () => ({
    openThreads: createStoredValue({ key: 'open-threads', schema: Schema.Array(Schema.String), fallback: [], storage }),
    window: createStoredValue({ key: 'window', schema: Schema.NullOr(Schema.Boolean), fallback: null, storage }),
  })
  const make = () => createThreadPaneVisibility({ thread, ...stores(), ...(options.limit === undefined ? {} : { limit: options.limit }) })
  const visibility = make()
  const actions = createDockPaneActions(visibility, { panels: () => [], close: () => {} })
  return { visibility, actions, show, make, stores }
}

describe('right pane visibility per thread', () => {
  it('starts closed on a thread where it was never opened', () => {
    const { actions, show } = fixture()
    expect(actions.isOpen()).toBe(false)
    show('session-new')
    expect(actions.isOpen()).toBe(false)
  })

  it('reopens on a thread left open and stays closed on one left closed', () => {
    const { actions, show } = fixture()
    actions.toggle()
    expect(actions.isOpen()).toBe(true)

    show('session-b')
    expect(actions.isOpen()).toBe(false)

    show('session-a')
    expect(actions.isOpen()).toBe(true)

    show('session-b')
    expect(actions.isOpen()).toBe(false)
  })

  it('closing on one thread leaves another thread open', () => {
    const { actions, show } = fixture()
    actions.open()
    show('session-b')
    actions.open()
    actions.close()
    expect(actions.isOpen()).toBe(false)
    show('session-a')
    expect(actions.isOpen()).toBe(true)
  })

  it('notifies subscribers when the thread on screen changes the open state', () => {
    const { actions, show } = fixture()
    actions.open()
    const changed = vi.fn()
    const off = actions.subscribe(changed)
    show('session-b')
    expect(changed).toHaveBeenCalled()
    off()
  })

  it('remembers open threads across a reload', () => {
    const { actions, show, make } = fixture()
    actions.open()
    show('session-b')
    const reloaded = make()
    expect(reloaded.get()).toBe(false)
    show('session-a')
    expect(reloaded.get()).toBe(true)
  })

  it('keeps an in-memory state when no thread is on screen', () => {
    const { actions, show } = fixture()
    show(undefined)
    expect(actions.isOpen()).toBe(false)
    actions.open()
    expect(actions.isOpen()).toBe(true)
    show('session-a')
    expect(actions.isOpen()).toBe(false)
    show(undefined)
    expect(actions.isOpen()).toBe(true)
  })

  it('drops the oldest open threads past the limit', () => {
    const { actions, show } = fixture({ limit: 2 })
    for (const id of ['session-1', 'session-2', 'session-3']) {
      show(id)
      actions.open()
    }
    show('session-1')
    expect(actions.isOpen()).toBe(false)
    show('session-3')
    expect(actions.isOpen()).toBe(true)
  })

  it('window scope restores the single shared state', () => {
    const { visibility, actions, show } = fixture()
    visibility.setScope('window')
    actions.open()
    show('session-b')
    expect(actions.isOpen()).toBe(true)
    visibility.setScope('thread')
    expect(actions.isOpen()).toBe(false)
  })
})

describe('thread panel chord', () => {
  it('uses VS Code secondary side bar chord (primary+alt+B) on every profile', () => {
    for (const binding of Object.values(THREAD_PANEL_TOGGLE_DEFAULTS)) {
      expect(binding).toEqual({ code: 'KeyB', modifiers: ['primary', 'alt'] })
    }
    expect(Object.keys(THREAD_PANEL_TOGGLE_DEFAULTS)).toEqual(['desktop:macos', 'desktop:windows', 'desktop:linux', 'web:macos', 'web:windows'])
  })
})
