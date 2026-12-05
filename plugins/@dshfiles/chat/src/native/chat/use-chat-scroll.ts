/** Composes viewport operations, reading policy, and history navigation for Chat. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { TranscriptViewMode, UnreadLanding } from '../../chat-settings.ts'
import type { ChatSnapshot } from '../contract/snapshot.ts'
import type { ChatViewSlotProps } from '../contract/slots.ts'
import { useChatNavigation, type ChatNavigation, type ChatNavigationInput } from './use-chat-navigation.ts'
import { useChatReading, type ChatReadingState } from './use-chat-reading.ts'
import { useChatViewport } from './use-chat-viewport.ts'
import type { FlowMotionRows } from './flow-motion.ts'
import { LocalAnswers, ownInputOf } from './follow-policy.ts'

/** Committed content and Session operations used to reconcile scroll ownership. */
export interface ChatScrollInput extends ChatNavigationInput {
  readonly chatScroll: ChatViewSlotProps['chatScroll']
  readonly order: readonly string[]
  readonly lastKey: string | null
  readonly lastIsUser: boolean
  readonly steeringId: string | null
  readonly submissionId: string | null
  /** The latest visible submission steers the running Turn instead of opening a new one. */
  readonly submissionSteers: boolean
  /** Key of the question or approval the open thread waits on; its answer counts as the reader's own input. */
  readonly pendingInteraction: string | null
  readonly running: boolean
  /** Enable the browser-local delayed-fold experiment and its input reveal animation. */
  readonly deferCompletedTurns: boolean
  /** A changed work-details preference resets fold reservations after the layout settles. */
  readonly transcriptView: TranscriptViewMode
  /** Mount the newest rows again, so following can reach the live tail. */
  readonly returnToTail: () => void
  /**
   * Mount the next rows below the reading window.
   * @returns whether the window moves, so the reader's screen position must be retained across the slide.
   */
  readonly loadNewer: () => boolean
  /** Newer rows stay unmounted below the window, so its floor is not the thread's tail. */
  readonly hasNewer: boolean
  readonly loadedTurns: ReturnType<ChatSnapshot['navigation']['items']>
  /** Opening at an unseen final answer, and the divider marking it. */
  readonly unread: {
    readonly landing: UnreadLanding
    readonly seenAnswer: ChatViewSlotProps['seenAnswer']
    readonly label: string
  }
}

interface ChatScrollState extends ChatReadingState {
  readonly listRef: RefObject<HTMLDivElement>
  readonly columnRef: RefObject<HTMLDivElement>
  readonly busyTurn: number | null
  readonly navigateToTurn: ChatNavigation['navigateToTurn']
  readonly loadEarlier: ChatNavigation['loadEarlier']
  readonly historyInputHeld: boolean
  readonly historyProcessing: boolean
  readonly historyPending: boolean
  readonly historyEdgeRef: (element: HTMLDivElement | null) => void
  readonly returnToBottom: () => void
  readonly loadNewer: () => void
  readonly motion: FlowMotionRows
}

/**
 * Coordinate scroll policy after Chat content commits. Initial history must be available
 * before automatic scroll or resize handling can initialize reading state and fold motion.
 * New submitted input supersedes pending reader sampling.
 * @param input - current Chat content, scroll memory, and history operations.
 * @returns element refs, visible reading state, and navigation callbacks.
 */
export function useChatScroll(input: ChatScrollInput): ChatScrollState {
  const {
    isOpen, order, firstSeq, lastKey, lastIsUser, steeringId, submissionId, submissionSteers, pendingInteraction, running,
    deferCompletedTurns, loadedTurns, chatScroll, hasMore, loadingOlder, historyLoadStatus,
    loadOlder, consumeOlder, loadThrough, transcriptView, unread, returnToTail, loadNewer, hasNewer,
  } = input
  const { viewport, listRef, columnRef } = useChatViewport()
  const [historyInputHeld, setHistoryInputHeld] = useState(false)
  const { reading, state } = useChatReading(viewport, chatScroll, loadedTurns.at(-1)?.turn ?? null)
  const navigationInput = useMemo(() => ({
    firstSeq, loadingOlder, hasMore, historyLoadStatus, isOpen, loadOlder, consumeOlder, loadThrough,
  }), [firstSeq, loadingOlder, hasMore, historyLoadStatus, isOpen, loadOlder, consumeOlder, loadThrough])
  const { navigation, busyTurn, historyPending, historyProcessing } = useChatNavigation(viewport, reading, navigationInput)
  const content = useRef<{ input: ChatScrollInput; applied: ChatScrollInput | null; opened: boolean; layoutChanged: boolean }>({
    input, applied: null, opened: false, layoutChanged: false,
  })
  // Sliding the window down to the newer rows unmounts rows above the viewport, so the reader's row is retained
  // across the commit the same way a history page retains it.
  const windowStep = useRef(false)
  const loadNewerRows = useCallback(() => {
    if (!content.current.opened || !loadNewer()) return
    viewport.beginPreserving()
    windowStep.current = viewport.preserving
  }, [viewport, loadNewer])
  useLayoutEffect(() => { reading.setNewerHidden(hasNewer) }, [reading, hasNewer])
  // dshfiles (PR #271 review): the waiting question is shared Session status, so only the occurrence whose own answer
  // card sent the answer follows its reply; another window or pane answering leaves this reader in place.
  const [answers] = useState(() => new LocalAnswers())
  useEffect(() => {
    const root = listRef.current?.closest('[data-conversation-scroll]') ?? null
    return root === null ? undefined : answers.watch(root)
  }, [answers, listRef])
  // A fold batch owns layout and scrolling until it lands: at the tail for own input or a following
  // reader, otherwise with the reader's content still. Growth consumes any room the landing installed.
  const cancelPendingFollow = useCallback(() => { viewport.motion.cancelInput() }, [viewport])

  // Without a saved reading position, a settled thread whose final answer this browser never reached opens at it.
  const landAtUnreadAnswer = useCallback((current: ChatScrollInput): boolean => {
    if (current.unread.landing !== 'final-answer' || current.running || current.chatScroll.read() !== null) return false
    const answer = viewport.latestFinalAnswer()
    if (answer === null || answer.anchorKey === current.unread.seenAnswer.read()) return false
    const landing = viewport.landAtUnread(answer.row, current.unread.label)
    if (landing === null) return false
    reading.acceptNavigation(landing)
    return true
  }, [viewport, reading])

  const processContent = useCallback(() => {
    const current = content.current.input
    if (!current.isOpen && !content.current.opened) return
    const previous = content.current.applied
    // dshfiles (round three F6): an answered question is own input too, so its reply comes into view.
    const answeredHere = answers.answeredHere(previous?.pendingInteraction ?? null)
    const { own: ownInput, steering: steeringInput, submission: submissionInput } = ownInputOf(previous, current, answeredHere)
    if (reading.pending && !ownInput) return
    content.current.applied = current
    answers.settle(current.pendingInteraction)
    if (current.isOpen && !content.current.opened) {
      content.current.opened = true
      navigation.reset()
      if (!landAtUnreadAnswer(current)) reading.restore()
      return
    }
    if (ownInput) {
      if (current.hasNewer) {
        current.returnToTail()
        reading.setNewerHidden(false)
      }
      navigation.cancel()
      viewport.clearUnread()
      if (current.deferCompletedTurns && reading.followInputFold(true)) return
      // Steering lands at once: the running Turn keeps streaming above its echo, and that growth would push
      // the echo down under a native animation.
      const steering = steeringInput || (submissionInput && current.submissionSteers)
      reading.followTail(current.deferCompletedTurns && !steering ? 'smooth' : 'instant')
      return
    }
    if (navigation.contentCommitted()) {
      navigation.reconcile()
      return
    }
    const tipChanged = previous === null || current.isOpen !== previous.isOpen
      || current.firstSeq !== previous.firstSeq || current.lastKey !== previous.lastKey
      || current.order.length !== previous.order.length || current.running !== previous.running
      || current.steeringId !== previous.steeringId || current.submissionId !== previous.submissionId
    if (tipChanged && reading.followingTail) {
      navigation.cancel()
      if (current.deferCompletedTurns && reading.followInputFold(false)) return
      reading.followTail()
    } else navigation.reconcile()
  }, [reading, navigation, viewport, landAtUnreadAnswer, answers])

  // Reaching the end of a settled thread is reading its answer.
  const seenAnswer = unread.seenAnswer
  useEffect(() => {
    if (!state.initialized || !state.followingTail || running) return
    const answer = viewport.latestFinalAnswer()
    if (answer !== null) seenAnswer.markSeen(answer.anchorKey)
  }, [state.initialized, state.followingTail, running, lastKey, viewport, seenAnswer])

  useLayoutEffect(() => {
    const disconnectViewport = viewport.connect({
      scroll: (event) => {
        if (!content.current.opened) return
        if (!event.movedByReader && viewport.motion.foldActive()) return
        reading.onScroll(event)
      },
      scrollEnd: (outer) => {
        reading.onScrollEnd(outer)
        navigation.requestHistoryCheck()
      },
      interact: () => {
        viewport.dropUnreadLanding()
        navigation.readerInteracted()
      },
      history: () => {
        setHistoryInputHeld(viewport.historyInputHeld)
        if (content.current.opened) navigation.requestHistoryCheck()
      },
      intent: () => {
        viewport.dropUnreadLanding()
        cancelPendingFollow()
        reading.interruptFollow()
      },
      resize: () => {
        if (!content.current.opened) return
        navigation.requestHistoryCheck()
        if (navigation.contentCommitted()) {
          navigation.reconcile()
          return
        }
        // dshfiles (unslop r5 C1): an unread landing the range could not reach on open keeps its place as the Turn's
        // tail mounts below it, instead of the policy following the new floor.
        const held = viewport.resumeUnreadLanding()
        if (held !== null) {
          reading.acceptNavigation(held)
          navigation.reconcile()
          return
        }
        if (!content.current.input.deferCompletedTurns || !viewport.motion.foldActive()) reading.onResize()
        navigation.reconcile()
      },
    })
    const disconnectReading = reading.connect((sample) => {
      navigation.readerSampled(sample)
      processContent()
      navigation.requestHistoryCheck()
    })
    return () => {
      disconnectViewport()
      disconnectReading()
      content.current.opened = false
      content.current.applied = null
    }
  }, [viewport, reading, navigation, processContent, cancelPendingFollow])

  useLayoutEffect(() => {
    const previous = content.current.input
    content.current.input = {
      order, lastKey, lastIsUser, steeringId, submissionId, submissionSteers, pendingInteraction, running, loadedTurns,
      chatScroll, deferCompletedTurns, transcriptView, unread, returnToTail, loadNewer, hasNewer, ...navigationInput,
    }
    if (!deferCompletedTurns) {
      cancelPendingFollow()
      reading.interruptFollow()
    }
    viewport.updateTurns(loadedTurns)
    const layoutChanged = previous.order !== order || previous.isOpen !== isOpen
    const historyConsumed = previous.historyLoadStatus === 'pendingConsumption' && historyLoadStatus === 'idle'
    const windowStepped = windowStep.current && (!isOpen || layoutChanged || historyConsumed)
    if (windowStepped) windowStep.current = false
    if (!isOpen || historyLoadStatus === 'error') viewport.cancelHistoryPrepend()
    else if (layoutChanged || historyConsumed) {
      const landing = windowStepped ? viewport.preserve() : viewport.finishHistoryPrepend()
      if (landing !== null) reading.preservePosition(landing)
    }
    if (layoutChanged) viewport.invalidate()
    content.current.layoutChanged ||= layoutChanged
    // Measuring here would force the layout the commit just invalidated, once per streamed publication.
    viewport.afterLayout(() => {
      const changed = content.current.layoutChanged
      content.current.layoutChanged = false
      viewport.reclaimBelow()
      processContent()
      if (changed && content.current.opened) reading.refreshActiveTurn()
      if (content.current.opened) navigation.requestHistoryCheck()
    })
  }, [
    viewport, reading, processContent, navigationInput, isOpen, order, lastKey, lastIsUser,
    steeringId, submissionId, submissionSteers, pendingInteraction, running, loadedTurns, chatScroll, deferCompletedTurns,
    transcriptView, cancelPendingFollow, unread,
  ])

  const previousView = useRef(transcriptView)
  useLayoutEffect(() => {
    if (previousView.current === transcriptView) return
    previousView.current = transcriptView
    cancelPendingFollow()
    reading.interruptFollow()
    return viewport.motion.onFoldIdle(() => {
      viewport.resetBelow()
      if (content.current.opened) reading.onResize()
    })
  }, [transcriptView, viewport, reading, cancelPendingFollow])

  const returnToBottom = useCallback(() => {
    returnToTail()
    reading.setNewerHidden(false)
    cancelPendingFollow()
    navigation.cancel()
    reading.followTail()
  }, [returnToTail, navigation, reading, cancelPendingFollow])

  return {
    listRef, columnRef, ...state, busyTurn, motion: viewport.motion,
    navigateToTurn: navigation.navigateToTurn,
    loadEarlier: navigation.loadEarlier,
    historyPending,
    historyProcessing,
    historyInputHeld,
    historyEdgeRef: viewport.setHistoryEdge,
    returnToBottom,
    loadNewer: loadNewerRows,
  }
}
