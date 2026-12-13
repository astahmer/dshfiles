import * as Schema from 'effect/Schema'
import { useSyncExternalStore } from 'react'
import type { StoredValue } from '@dshfiles/plugin-ui/hooks/stored-value'
import { createStoredValue } from '@dshfiles/plugin-ui/hooks/stored-value'
import type { ThreadOnScreenObservable } from './thread-on-screen.js'

/** Whether the right pane belongs to each thread (VS Code's secondary side bar per editor) or to the whole window. */
export type RightPaneScope = 'thread' | 'window'

/** Threads whose right pane was left open, oldest first. Closed and never-opened threads are simply absent. */
export const rightPaneOpenThreads = createStoredValue({
  key: 'dshfiles.workbench.right-pane-open-threads.v1',
  schema: Schema.Array(Schema.String),
  fallback: [],
})

/** The right pane's open state, as the dock actions and the controls that show it read and write it. */
export interface PaneVisibility {
  readonly get: () => boolean
  readonly set: (open: boolean) => void
  readonly subscribe: (listener: () => void) => () => void
  readonly useValue: () => boolean
}

export interface ThreadPaneVisibility extends PaneVisibility {
  /** Settings are readable only from components, so the component that reads them pushes the scope here. */
  readonly setScope: (scope: RightPaneScope) => void
}

/** Enough to remember every thread a user works in for months; the oldest open entries fall off first. */
const DEFAULT_LIMIT = 500

/**
 * The right pane's visibility keyed by the thread on screen: opening it in one thread never opens it in another, and
 * a thread left with its pane open shows it again when it comes back. A thread never opened reads as closed, so a new
 * thread starts without the pane. A New-thread draft already has its Session id, so a pane opened on a draft stays
 * open once it is sent. With no thread on screen (a destination page) the state is kept in memory only.
 *
 * In `window` scope the original single browser-wide value applies, so the previous behaviour stays one setting away.
 */
export const createThreadPaneVisibility = (options: {
  readonly thread: ThreadOnScreenObservable<string | undefined>
  readonly openThreads: StoredValue<readonly string[], readonly string[]>
  readonly window: StoredValue<boolean | null, null>
  readonly limit?: number
}): ThreadPaneVisibility => {
  const limit = options.limit ?? DEFAULT_LIMIT
  const listeners = new Set<() => void>()
  let scope: RightPaneScope = 'thread'
  let unthreaded = false
  const notify = (): void => {
    for (const listener of [...listeners]) listener()
  }

  const get = (): boolean => {
    if (scope === 'window') return options.window.get() === true
    const thread = options.thread.getSnapshot()
    if (thread === undefined) return unthreaded
    return options.openThreads.get().includes(thread)
  }

  const set = (open: boolean): void => {
    if (scope === 'window') {
      options.window.set(open)
      return
    }
    const thread = options.thread.getSnapshot()
    if (thread === undefined) {
      if (unthreaded === open) return
      unthreaded = open
      notify()
      return
    }
    const current = options.openThreads.get()
    if (current.includes(thread) === open) return
    const others = current.filter(id => id !== thread)
    const next = open ? [...others, thread] : others
    options.openThreads.set(next.length > limit ? next.slice(next.length - limit) : next)
  }

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener)
    const offThread = options.thread.subscribe(listener)
    const offThreads = options.openThreads.subscribe(listener)
    const offWindow = options.window.subscribe(listener)
    return () => {
      listeners.delete(listener)
      offThread()
      offThreads()
      offWindow()
    }
  }

  const setScope = (next: RightPaneScope): void => {
    if (next === scope) return
    scope = next
    notify()
  }

  return { get, set, subscribe, setScope, useValue: () => useSyncExternalStore(subscribe, get, get) }
}
