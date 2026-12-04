import type { RenderEntry } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionSeq } from '@deepseek-ai/dsh-session/types'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { chatRenderKey } from './native/chat/render-entry.ts'

/**
 * Which transcript rows a thread mounts. The Host already opens a thread on a window of its latest Turns, but on agent
 * threads that window holds hundreds of messages and tool results, and mounting all of them is what made a sidebar
 * click block the main thread for seconds. The view mounts rows around the reader and pages in both directions: down
 * toward the newest row while they follow it, and up into mounted rows, then the Host's pages, when they read back.
 * Once they leave the newest row the window is bounded on both sides, so rows streaming in below do not mount, and a
 * Turn jump re-pins a bounded window instead of mounting everything it loaded.
 */
export class TranscriptWindow {
  /** Rows a thread opens with: more than a tall viewport holds, so the first paint already fills it. */
  static readonly openingRows = 24
  /** Rows one step mounts toward older or newer rows. */
  static readonly growthRows = 24
  /** Steps an open may take on its own while its rows do not fill the view; scrolling up takes the rest. */
  static readonly openingFillSteps = 3
  /**
   * Most rows mounted while the reader is off the newest row. Reading up or down moves this window; without the bound
   * the rows below a historical position kept mounting as the thread streamed, so a long session's DOM only grew.
   */
  static readonly pinnedRows = 120

  /** Index of the first mounted row when a thread opens, keeping a restored reading position mounted. */
  static openingStart(input: { readonly count: number; readonly anchorIndex: number | null }): number {
    const tail = Math.max(0, input.count - TranscriptWindow.openingRows)
    return input.anchorIndex === null ? tail : Math.min(tail, Math.max(0, input.anchorIndex - TranscriptWindow.growthRows))
  }

  /** Index of the first mounted row after one step toward older rows. */
  static grownStart(start: number): number {
    return Math.max(0, start - TranscriptWindow.growthRows)
  }

  /** Index of the first mounted row after one step toward newer rows. */
  static pagedStart(input: { readonly count: number; readonly start: number }): number {
    return Math.min(Math.max(0, input.count - 1), input.start + TranscriptWindow.growthRows)
  }

  /** Index one past the last mounted row: the bounded suffix never reaches past it. */
  static windowEnd(input: { readonly count: number; readonly start: number }): number {
    return Math.min(input.count, input.start + TranscriptWindow.pinnedRows)
  }

  /**
   * Index of the first mounted row after a jump to a loaded row: one row of context above it, and a full window even
   * when the row sits among the newest ones.
   */
  static jumpStart(input: { readonly count: number; readonly index: number }): number {
    return Math.max(0, Math.min(input.index - 1, input.count - TranscriptWindow.pinnedRows))
  }

  /**
   * Index of the last loaded row that starts at or before `seq`, or null when the jump is beyond the loaded rows.
   * @param seqs - each row's first sequence, in transcript order; undefined when unknown.
   */
  static coveringIndex(input: { readonly seqs: readonly (number | undefined)[]; readonly seq: number }): number | null {
    for (let index = input.seqs.length - 1; index >= 0; index--) {
      const rowSeq = input.seqs[index]
      if (rowSeq !== undefined && rowSeq <= input.seq) return index
    }
    return null
  }

  /**
   * The Chat order keys the mounted window renders. A row's first sequence bounds it from above, so a group mounted
   * last keeps every member: the bound below is the first hidden row's sequence, not the last mounted row's.
   * @param firstSeq - first sequence of the first mounted row; null when no older row is hidden.
   * @param newerSeq - first sequence of the first row hidden below the window; null when none is hidden.
   */
  static mountedOrder<Key extends string>(input: {
    readonly order: readonly Key[]
    readonly seqOf: (key: Key) => number | undefined
    readonly firstSeq: number | null
    readonly newerSeq: number | null
  }): readonly Key[] {
    const { firstSeq, newerSeq } = input
    if (firstSeq === null && newerSeq === null) return input.order
    return input.order.filter(key => {
      const seq = input.seqOf(key)
      if (seq === undefined) return true
      return (firstSeq === null || seq >= firstSeq) && (newerSeq === null || seq < newerSeq)
    })
  }

  /** Whether a saved reading anchor (`data-chat-anchor-key`) belongs to this row. */
  static holdsAnchor(entry: RenderEntry, anchorKey: string, members: (groupKey: string) => readonly string[]): boolean {
    if (entry.kind === 'group')
      return anchorKey === `group:${entry.key}` || members(entry.key).some(key => anchorKey === key || anchorKey.startsWith(`[${JSON.stringify(key)},`))
    return anchorKey === entry.key || anchorKey.startsWith(`[${JSON.stringify(entry.key)},`)
  }
}

/**
 * Where the mounted window sits: on the newest rows with a row budget, on the oldest loaded rows, or on a reading row
 * by identity.
 */
type Pin = { readonly kind: 'tail'; readonly rows: number } | { readonly kind: 'head' } | { readonly kind: 'row'; readonly key: string }

interface WindowInput {
  /** History is open. */
  readonly ready: boolean
  /** Whether the reader follows the newest row; the window slides with the tail until they leave it. */
  readonly following: () => boolean
  readonly entries: readonly RenderEntry[]
  /** First Session sequence a row shows; undefined while its Node is not loaded. */
  readonly seqOf: (entry: RenderEntry) => number | undefined
  readonly members: (groupKey: string) => readonly string[]
  readonly savedAnchor: () => string | null
  readonly hasMore: boolean
  readonly loadOlder: () => void
  readonly loadThrough: (seq: SessionSeq) => Promise<void>
}

/**
 * Mount a bounded window of a thread's rows and page it in both directions.
 * @returns the mounted rows, the rows still mounted on either side, and history operations that stop at the window.
 */
export const useTranscriptWindow = (input: WindowInput) => {
  const { ready, following, entries, seqOf, members, savedAnchor, hasMore, loadOlder, loadThrough } = input
  // Undefined until the open decides, so the first render can already show the restored reading position.
  const [pin, setPin] = useState<Pin | undefined>(undefined)
  const [pendingJump, setPendingJump] = useState<number | null>(null)
  const lastStart = useRef(0)
  // The first row a following reader had mounted, kept so leaving the tail holds it even when rows arrive in the same
  // commit that reports the reader left. A layout effect records it, so a re-rendered commit cannot move this history.
  const previousTailKey = useRef<string | undefined>(undefined)
  const followedTail = useRef(false)

  const nowFollowing = following()
  const tailRows = pin?.kind === 'tail' ? pin.rows : TranscriptWindow.openingRows
  const tailStart = Math.max(0, entries.length - tailRows)
  const tailRow = entries[tailStart]
  const tailKey = tailRow === undefined ? undefined : chatRenderKey(tailRow)
  /** The reader was on the tail and is not any more: the window must hold the row it had instead of sliding. */
  const tailExiting = pin?.kind === 'tail' && followedTail.current && !nowFollowing

  const indexOfKey = (key: string | undefined): number => (key === undefined ? -1 : entries.findIndex(entry => chatRenderKey(entry) === key))

  let start: number
  if (pin === undefined) {
    if (nowFollowing) start = tailStart
    else {
      const exitIndex = indexOfKey(previousTailKey.current)
      if (exitIndex !== -1) start = exitIndex
      else {
        const anchor = savedAnchor()
        const anchorIndex = anchor === null ? -1 : entries.findIndex(entry => TranscriptWindow.holdsAnchor(entry, anchor, members))
        start = TranscriptWindow.openingStart({ count: entries.length, anchorIndex: anchorIndex === -1 ? null : anchorIndex })
      }
    }
  } else if (pin.kind === 'tail') {
    const exitIndex = tailExiting ? indexOfKey(previousTailKey.current) : -1
    start = exitIndex === -1 ? tailStart : exitIndex
  } else if (pin.kind === 'head') {
    start = 0
  } else {
    const index = indexOfKey(pin.key)
    // A regrouping can retire the start row's identity; keep the same position instead of collapsing the window.
    start = index === -1 ? Math.min(lastStart.current, Math.max(0, entries.length - 1)) : index
  }
  lastStart.current = start
  const end = TranscriptWindow.windowEnd({ count: entries.length, start })
  const followsTail = pin === undefined ? nowFollowing : pin.kind === 'tail' && !tailExiting

  const openingRow = pin === undefined && ready && !followsTail ? entries[start] : undefined
  const openingKey = openingRow === undefined ? undefined : chatRenderKey(openingRow)
  useLayoutEffect(() => {
    if (openingKey !== undefined) setPin({ kind: 'row', key: openingKey })
  }, [openingKey])

  useLayoutEffect(() => {
    if (!tailExiting) return
    const key = previousTailKey.current ?? tailKey
    if (key !== undefined) setPin({ kind: 'row', key })
  }, [tailExiting, tailKey])

  useLayoutEffect(() => {
    followedTail.current = nowFollowing
    if (nowFollowing && tailKey !== undefined) previousTailKey.current = tailKey
  }, [nowFollowing, tailKey])

  // A jump beyond the loaded rows asks the Host; the window stays on the oldest loaded rows until that page lands.
  useLayoutEffect(() => {
    if (pendingJump === null) return
    const index = TranscriptWindow.coveringIndex({ seqs: entries.map(seqOf), seq: pendingJump })
    if (index === null) return
    setPendingJump(null)
    const row = entries[TranscriptWindow.jumpStart({ count: entries.length, index })]
    setPin(row === undefined ? { kind: 'head' } : { kind: 'row', key: chatRenderKey(row) })
  }, [pendingJump, entries, seqOf])

  const mounted = useMemo(() => (start === 0 && end === entries.length ? entries : entries.slice(start, end)), [entries, start, end])
  const startEntry = mounted[0]
  const firstHiddenNewer = entries[end]
  const firstSeq = startEntry === undefined ? null : (seqOf(startEntry) ?? null)
  const newerSeq = firstHiddenNewer === undefined ? null : (seqOf(firstHiddenNewer) ?? null)
  const hiddenNewer = entries.length - end

  const pinAt = useCallback(
    (index: number) => {
      const entry = entries[index]
      setPin(entry === undefined ? { kind: 'head' } : { kind: 'row', key: chatRenderKey(entry) })
    },
    [entries],
  )

  const loadOlderRows = useCallback(() => {
    setPendingJump(null)
    if (start > 0) {
      pinAt(TranscriptWindow.grownStart(start))
      return
    }
    // Hold the oldest loaded row by identity: a Host page above it must not pull the reader's rows out of the window.
    pinAt(0)
    loadOlder()
  }, [start, pinAt, loadOlder])

  const loadNewerRows = useCallback((): boolean => {
    if (hiddenNewer === 0) return false
    setPendingJump(null)
    pinAt(TranscriptWindow.pagedStart({ count: entries.length, start }))
    return true
  }, [hiddenNewer, entries.length, start, pinAt])

  const pinTail = useCallback((rows: number) => {
    setPendingJump(null)
    setPin(current => (current?.kind === 'tail' && current.rows === rows ? current : { kind: 'tail', rows }))
  }, [])

  /** Return to the newest row: the window slides with the tail again and streaming rows mount. */
  const returnToTail = useCallback(() => {
    if (ready) pinTail(TranscriptWindow.openingRows)
  }, [ready, pinTail])

  /**
   * Drop a reading window once the reader is back on the newest row; the scroll owner calls it while they follow it.
   * The rows already mounted up to the bound stay mounted, so an opening fill is not undone.
   */
  const keepTail = useCallback(() => {
    if (ready) pinTail(Math.min(TranscriptWindow.pinnedRows, Math.max(TranscriptWindow.openingRows, end - start)))
  }, [ready, end, start, pinTail])

  const loadThroughRows = useCallback(
    (seq: SessionSeq): Promise<void> => {
      const index = TranscriptWindow.coveringIndex({ seqs: entries.map(seqOf), seq })
      if (index !== null) {
        setPendingJump(null)
        pinAt(TranscriptWindow.jumpStart({ count: entries.length, index }))
        return Promise.resolve()
      }
      const restore = entries[start]
      const restoreKey = restore === undefined ? undefined : chatRenderKey(restore)
      setPendingJump(seq)
      setPin({ kind: 'head' })
      return loadThrough(seq).then(undefined, (error: unknown) => {
        setPendingJump(current => (current === seq ? null : current))
        setPin(current => (current?.kind === 'head' ? (restoreKey === undefined ? { kind: 'head' } : { kind: 'row', key: restoreKey }) : current))
        throw error
      })
    },
    [entries, seqOf, start, pinAt, loadThrough],
  )

  return {
    entries: mounted,
    hidden: start,
    hiddenNewer,
    hasMore: hasMore || start > 0,
    hasNewer: hiddenNewer > 0,
    firstSeq,
    /** First sequence of the rows kept unmounted below the window; null when none are hidden. */
    newerSeq,
    keepTail,
    loadOlder: loadOlderRows,
    loadNewer: loadNewerRows,
    returnToTail,
    loadThrough: loadThroughRows,
  }
}
