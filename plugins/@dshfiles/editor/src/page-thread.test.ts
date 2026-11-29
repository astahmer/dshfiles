import { describe, expect, it } from 'vitest'
import { createFollowedSession } from './followed-session.js'
import { createPageThreads } from './page-thread.js'

const memoryStorage = () => {
  const items = new Map<string, string>()
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  }
}

const screen = (initial: string | undefined) => {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    set: (next: string | undefined) => {
      value = next
      for (const listener of listeners) listener()
    },
  }
}

/** One page lifetime: the thread on screen, the followed session and the Files and Artifacts picks over one storage. */
const boot = (storage: ReturnType<typeof memoryStorage>, onScreen: string | undefined) => {
  const shown = screen(onScreen)
  const followed = createFollowedSession(shown)
  const stop = followed.start()
  const files = createPageThreads({ followed, storage: () => storage })
  const artifacts = createPageThreads({ followed, storage: () => storage })
  return { shown, followed, stop, files, artifacts }
}

describe('page thread picks', () => {
  it('keeps Files on A and Artifacts on B at the same time, without moving the followed thread', () => {
    const page = boot(memoryStorage(), 'session-x')
    const filesPage = page.files.occurrence('files/main')
    const otherFiles = page.files.occurrence('files/second')
    const artifactsPage = page.artifacts.occurrence('artifacts/main')
    const offFiles = filesPage.subscribe(() => {})
    const offArtifacts = artifactsPage.subscribe(() => {})

    filesPage.select('session-a')
    artifactsPage.select('session-b')

    expect(filesPage.picked()).toBe('session-a')
    expect(artifactsPage.picked()).toBe('session-b')
    expect(otherFiles.picked()).toBeUndefined()
    // The side editor reads the followed thread; a page pick no longer moves it.
    expect(page.followed.get()).toBe('session-x')
    offFiles()
    offArtifacts()
    page.stop()
  })

  it('restores each occurrence pick after a reload while the same thread is on screen', () => {
    const storage = memoryStorage()
    const first = boot(storage, 'session-x')
    first.files.occurrence('files/main').select('session-a')
    first.artifacts.occurrence('artifacts/main').select('session-b')
    first.stop()

    const second = boot(storage, 'session-x')
    expect(second.files.occurrence('files/main').picked()).toBe('session-a')
    expect(second.artifacts.occurrence('artifacts/main').picked()).toBe('session-b')
    second.stop()

    // Booted on the workbench with no thread on screen, the picks still apply.
    const third = boot(storage, undefined)
    expect(third.files.occurrence('files/main').picked()).toBe('session-a')
    third.stop()
  })

  it('hands a page back to the thread on screen once another one comes on screen, and forgets the pick', () => {
    const storage = memoryStorage()
    const page = boot(storage, 'session-x')
    const filesPage = page.files.occurrence('files/main')
    const changes: string[] = []
    const off = filesPage.subscribe(() => changes.push(filesPage.picked() ?? 'followed'))
    filesPage.select('session-a')

    page.shown.set('session-y')
    expect(filesPage.picked()).toBeUndefined()
    expect(changes.at(-1)).toBe('followed')
    off()
    page.stop()

    const reloaded = boot(storage, 'session-x')
    expect(reloaded.files.occurrence('files/main').picked()).toBeUndefined()
    reloaded.stop()
  })

  it('releases only its own kind: a file opened in the editor resets Files pages, not Artifacts', () => {
    const page = boot(memoryStorage(), 'session-x')
    const filesPage = page.files.occurrence('files/main')
    const artifactsPage = page.artifacts.occurrence('artifacts/main')
    const notFiles = filesPage.subscribe(() => {})
    filesPage.select('session-a')
    artifactsPage.select('session-b')

    page.files.release()
    expect(filesPage.picked()).toBeUndefined()
    expect(artifactsPage.picked()).toBe('session-b')

    // A later pick applies again.
    filesPage.select('session-c')
    expect(filesPage.picked()).toBe('session-c')
    notFiles()
    page.stop()
  })
})
