/** Questions another machine holds open, presented through the same card a forwarded request uses. */
import type { AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions/types'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { RemoteInteraction, RemoteQuestionAnswer } from '@dshfiles/multi-host/api'
import type { QuestionWaitAddress } from '@dshfiles/multi-host/question-wait-remote'
import type { ClaimHandle } from './foreground-request.ts'
import type { QuestionAnswer, QuestionWaterfallChannel } from './native/contract/slots.ts'

type QuestionRow = RemoteInteraction & { readonly request: Extract<RemoteInteraction['request'], { readonly kind: 'question' }> }

const isQuestion = (row: RemoteInteraction): row is QuestionRow => row.request.kind === 'question'

/** One wire question as the card reads it. Only the fields the card renders cross; a `plan-review` intent stays one. */
const toItem = (question: QuestionRow['request']['questions'][number]): AskUserQuestionItem => {
  const { detail, header, intent, multiSelect, options } = question
  return {
    id: question.id,
    question: question.question,
    ...(detail !== undefined && { detail }),
    ...(header !== undefined && { header }),
    ...(multiSelect !== undefined && { multiSelect }),
    ...(options !== undefined && {
      options: options.map(option => ({ label: option.label, ...(option.description !== undefined && { description: option.description }) })),
    }),
    ...(intent?.kind === 'plan-review' && {
      intent: {
        kind: 'plan-review' as const,
        approve: intent.approve,
        ...(intent.callId !== undefined && { callId: brandString<ToolCallId>(intent.callId) }),
      },
    }),
  }
}

/** The card a request is presented through; the registry that owns it decides when a tool-call card ends. */
export interface RemoteQuestionCard {
  readonly attachWaterfall: (channel: QuestionWaterfallChannel) => void
  readonly detachWaterfall: (channel: QuestionWaterfallChannel) => void
  readonly onPresentation: (listener: (visible: boolean) => void) => () => void
  readonly trackRequest: (completion: Promise<void>) => () => void
  /** End a card nothing else can close: a blocking request has no tool call for the projection to settle. */
  readonly remove: () => void
}

/** What the owning runtime's Host path offers one card. */
export interface RemoteQuestionPorts {
  readonly cardFor: (input: {
    readonly sessionId: SessionId
    readonly questions: readonly AskUserQuestionItem[]
    readonly callId: ToolCallId | undefined
  }) => RemoteQuestionCard
  readonly claim: (address: QuestionWaitAddress, signal: AbortSignal) => Promise<ClaimHandle | undefined>
  readonly answer: (input: { readonly sessionId: string; readonly interactionId: string; readonly answer: RemoteQuestionAnswer }) => Promise<void>
  readonly decline: (input: { readonly sessionId: string; readonly interactionId: string; readonly reason: 'cancelled' | 'timed-out' }) => Promise<void>
  /** A held request ended: the projection may now close its card. */
  readonly ended: () => void
}

interface Presented {
  readonly card: RemoteQuestionCard
  readonly callId: string | undefined
  readonly finish: () => void
}

/** Keep the cards equal to what the owners hold. The owner decides: an answer it refuses stays a failed attempt here. */
export class RemoteQuestions {
  readonly #presented = new Map<string, Presented>()
  readonly #ports: RemoteQuestionPorts

  constructor(ports: RemoteQuestionPorts) {
    this.#ports = ports
  }

  #channel(row: QuestionRow, remainingMs?: number, releaseClaim?: () => void): QuestionWaterfallChannel {
    const { id: interactionId, sessionId } = row
    const decline = (reason: 'cancelled' | 'timed-out'): void => {
      // A refused decline leaves the request held, so the next sync keeps its card; the owner's own timer still runs.
      this.#ports.decline({ sessionId, interactionId, reason }).catch((error: unknown) => {
        console.error('user-questions: the remote host did not take this cancellation', error)
      })
    }
    return {
      deadline: remainingMs === undefined ? undefined : Date.now() + remainingMs,
      resolve: (answer: QuestionAnswer) => this.#ports.answer({ sessionId, interactionId, answer }),
      reject: code => {
        // The owner must be able to time out even if this cancellation RPC never reaches it.
        releaseClaim?.()
        decline(code === 'ASK_CANCELLED' ? 'cancelled' : 'timed-out')
      },
      // Leaving the seat here hands nothing on: the owner keeps the request for its own UI.
      delegate: () => undefined,
    }
  }

  #present(row: QuestionRow): void {
    const callId = row.request.callId
    const card = this.#ports.cardFor({
      sessionId: SessionId(row.sessionId),
      questions: row.request.questions.map(toItem),
      callId: callId === undefined ? undefined : brandString<ToolCallId>(callId),
    })
    const { timedDelivery } = row.request
    const completion = Promise.withResolvers<void>()
    const stopTracking = card.trackRequest(completion.promise)
    let channel: QuestionWaterfallChannel | undefined
    const setChannel = (next?: QuestionWaterfallChannel): void => {
      if (channel === next) return
      if (channel !== undefined) card.detachWaterfall(channel)
      channel = next
      if (channel !== undefined) card.attachWaterfall(channel)
    }
    let stopPresentation: (() => void) | undefined
    if (timedDelivery === undefined || callId === undefined) {
      setChannel(this.#channel(row, row.request.remainingMs))
    } else {
      const address = { runtimeId: row.runtimeId, sessionId: row.sessionId, interactionId: row.id, callId, deliveryId: timedDelivery }
      // Delivery and countdown are independent: the exact waterfall accepts a human
      // answer even when this browser has no usable native timer claim.
      const manual = this.#channel(row)
      setChannel(manual)
      let current: AbortController | undefined
      let countdownEnded = false
      const release = (lifetime: AbortController): void => {
        if (current !== lifetime) return
        current = undefined
        lifetime.abort()
        setChannel(manual)
      }
      stopPresentation = card.onPresentation(visible => {
        if (!visible) {
          if (current !== undefined) release(current)
          return
        }
        if (current !== undefined || countdownEnded) return
        const lifetime = new AbortController()
        current = lifetime
        void this.#presentClaim(address, lifetime.signal, remainingMs => {
          setChannel(this.#channel(row, remainingMs, () => {
            if (current !== lifetime) return
            countdownEnded = true
            release(lifetime)
          }))
        })
          .finally(() => release(lifetime))
      })
    }
    this.#presented.set(this.#key(row), {
      card,
      callId,
      finish: () => {
        stopPresentation?.()
        setChannel()
        stopTracking()
        completion.resolve()
      },
    })
  }

  async #presentClaim(address: QuestionWaitAddress, signal: AbortSignal, present: (remainingMs: number) => void): Promise<void> {
    let stream: ClaimHandle | undefined
    try {
      stream = await this.#ports.claim(address, signal)
      if (signal.aborted || stream === undefined) return
      const frames = stream[Symbol.asyncIterator]()
      const opening = await frames.next()
      if (signal.aborted || opening.done) return
      present(opening.value.remainingMs)
      await frames.next()
    } catch {
      // The owner keeps the question; its native deadline and late-answer projection remain authoritative.
    } finally {
      stream?.dispose()
    }
  }

  #key(row: QuestionRow): string {
    return JSON.stringify([row.runtimeId, row.sessionId, row.id, row.request.timedDelivery])
  }

  sync(rows: readonly RemoteInteraction[]): void {
    const held = rows.filter(isQuestion)
    const current = new Set(held.map(row => this.#key(row)))
    let ended = false
    for (const [id, presented] of this.#presented) {
      if (current.has(id)) continue
      this.#presented.delete(id)
      this.#end(presented)
      ended = true
    }
    for (const row of held) if (!this.#presented.has(this.#key(row))) this.#present(row)
    if (ended) this.#ports.ended()
  }

  #end(presented: Presented): void {
    presented.finish()
    if (presented.callId === undefined) presented.card.remove()
  }

  dispose(): void {
    for (const presented of this.#presented.values()) presented.finish()
    this.#presented.clear()
  }
}
