import { createStoredValue } from '@dshfiles/plugin-ui/hooks/stored-value'
import * as Schema from 'effect/Schema'

/** The thread a page occurrence was switched to, and the thread on screen when it was. */
const pickSchema = Schema.NullOr(Schema.Struct({ threadId: Schema.String.check(Schema.isMinLength(1)), followed: Schema.NullOr(Schema.String) }))

type PickStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

interface FollowedThread {
  readonly get: () => string | undefined
  readonly subscribe: (listener: () => void) => () => void
}

/** One Files or Artifacts page occurrence's own thread choice. */
export interface PageThread {
  /** The thread picked in this occurrence, while it still applies. */
  readonly picked: () => string | undefined
  readonly select: (threadId: string) => void
  readonly subscribe: (listener: () => void) => () => void
}

/**
 * The thread picks of one page kind, one per occurrence and saved under that occurrence's key, so a pick in one Files
 * or Artifacts page never moves another page or the side editor. A pick lasts as the shared pick used to: until another
 * thread comes on screen, or `release` (a file opened in the editor) hands every page of this kind back to the thread
 * on screen.
 */
export const createPageThreads = (options: { readonly followed: FollowedThread; readonly storage?: () => PickStorage | null }) => {
  const occurrences = new Map<string, PageThread>()
  const releaseListeners = new Set<() => void>()
  let releases = 0

  const occurrence = (key: string): PageThread => {
    const known = occurrences.get(key)
    if (known !== undefined) return known
    const stored = createStoredValue({ key, schema: pickSchema, fallback: null, storage: options.storage })
    // A pick restored from storage predates every release of this page lifetime.
    let pickedAt = 0
    const picked = (): string | undefined => {
      const pick = stored.get()
      if (pick === null || pickedAt < releases) return undefined
      const followed = options.followed.get()
      return followed === undefined || followed === pick.followed ? pick.threadId : undefined
    }
    const settle = (): void => {
      if (stored.get() !== null && picked() === undefined) stored.remove()
    }
    const thread: PageThread = {
      picked,
      select: threadId => {
        pickedAt = releases
        stored.set({ threadId, followed: options.followed.get() ?? null })
      },
      subscribe: listener => {
        const onChange = (): void => {
          settle()
          listener()
        }
        settle()
        const offStored = stored.subscribe(listener)
        const offFollowed = options.followed.subscribe(onChange)
        releaseListeners.add(onChange)
        return () => {
          offStored()
          offFollowed()
          releaseListeners.delete(onChange)
        }
      },
    }
    occurrences.set(key, thread)
    return thread
  }

  return {
    occurrence,
    release: (): void => {
      releases += 1
      for (const listener of [...releaseListeners]) listener()
    },
  }
}
