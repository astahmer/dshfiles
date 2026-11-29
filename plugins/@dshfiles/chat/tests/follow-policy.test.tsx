// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocalAnswers, ownInputOf, ReadingFollowIntent, type OwnInputFacts } from '../src/native/chat/follow-policy.ts'
import { LocalFollowIntent, ScrollFollow } from '../src/native/chat/use-scroll-follow.ts'

// The package index pulls icon sets this plugin does not install; the approval card needs only these two.
vi.mock('@deepseek-ai/dsh-client-ui-primitives', async () => ({
  Button: (await import('@deepseek-ai/dsh-client-ui-primitives/src/Button.tsx')).Button,
  StateDot: (await import('@deepseek-ai/dsh-client-ui-primitives/src/StateDot.tsx')).StateDot,
}))

interface ApprovalCardProps {
  readonly requestKey: string
  readonly title: string
  readonly canAnswer: () => boolean
  readonly onAllow: () => Promise<void>
  readonly onReject: () => Promise<void>
  readonly t: (key: string) => string
  readonly renderSlot: () => null
}
// The native approval card, loaded from its source untyped: that source repeats the slot augmentation the package's
// lib types already declare, so a typed import fails tsc (TS2717). The props it reads are stated above.
const APPROVAL_CARD: string = '@deepseek-ai/dsh-client-ui-approval/src/client/ApprovalCard.tsx'
// SAFETY: the module is the native ApprovalCard source, whose component takes the props in ApprovalCardProps.
const { ApprovalCard } = (await import(APPROVAL_CARD)) as { readonly ApprovalCard: (props: ApprovalCardProps) => ReactNode }

/** One waiting approval as the native `PendingApproval` answers it: once, then no longer answerable. */
const pendingApproval = (key: string) => {
  let settled = false
  return {
    key,
    get answerable(): boolean {
      return !settled
    },
    answer: (): Promise<void> => {
      settled = true
      return Promise.resolve()
    },
  }
}
type Approval = ReturnType<typeof pendingApproval>

describe('reading follow intent', () => {
  it('reports one value for follow state and its pending sample', () => {
    const intent = new ReadingFollowIntent(false)
    expect(intent.following).toBe(false)
    expect(intent.pending).toBe(false)
    intent.beginSample()
    expect(intent.pending).toBe(true)
    expect(intent.following).toBe(false)
    intent.setFollowing(true)
    expect(intent.following).toBe(true)
    expect(intent.pending).toBe(true)
    intent.endSample()
    expect(intent.pending).toBe(false)
    expect(intent.following).toBe(true)
    intent.setFollowing(false)
    expect(intent.pending).toBe(false)
    expect(intent.following).toBe(false)
  })

  it('cannot leave a sample pending after the intent is released for navigation', () => {
    const intent = new ReadingFollowIntent(true)
    intent.beginSample()
    intent.setFollowing(false)
    intent.endSample()
    expect(intent.pending).toBe(false)
    intent.beginSample()
    intent.endSample()
    intent.endSample()
    expect(intent.pending).toBe(false)
    expect(intent.following).toBe(false)
  })
})

describe('scroll follow', () => {
  const metrics = (top: number) => ({ top, height: 400, floor: 600 })

  it('adopts follow intent through its owner instead of keeping a second boolean', () => {
    const intent = new ReadingFollowIntent(false)
    const follow = new ScrollFollow(intent, 4)
    expect(follow.active).toBe(false)
    follow.toBottom(document.createElement('div'), { top: 0, height: 400, floor: 0 }, 'instant')
    expect(intent.following).toBe(true)
    expect(follow.active).toBe(true)
    follow.setFollowing(false)
    expect(intent.following).toBe(false)
    expect(follow.animating).toBe(false)
  })

  it('lets a reader sample settle the owner it shares with the reading policy', () => {
    const intent = new LocalFollowIntent(true)
    const follow = new ScrollFollow(intent, 4)
    follow.sample(metrics(10), true)
    expect(intent.following).toBe(false)
    follow.sample(metrics(596), true)
    expect(intent.following).toBe(true)
  })
})

describe("what counts as the reader's own input", () => {
  const settled: OwnInputFacts = {
    lastKey: 'answer-1',
    lastIsUser: false,
    steeringId: null,
    submissionId: null,
    pendingInteraction: null,
  }

  it('follows a message the reader sent, as before', () => {
    expect(ownInputOf(settled, { ...settled, lastKey: 'user-2', lastIsUser: true }, false)).toEqual({ own: true, steering: false, submission: false })
    expect(ownInputOf(settled, { ...settled, submissionId: 'request-2' }, false)).toEqual({ own: true, steering: false, submission: true })
    expect(ownInputOf(settled, { ...settled, steeringId: 'rpc-2' }, false)).toEqual({ own: true, steering: true, submission: false })
  })

  it('follows a question answered here like a sent message, so the reply comes into view (round three F6)', () => {
    const asking = { ...settled, pendingInteraction: 'question-7' }
    expect(ownInputOf(settled, asking, false).own).toBe(false)
    expect(ownInputOf(asking, { ...asking, pendingInteraction: null }, true)).toEqual({ own: true, steering: false, submission: false })
    // A question replaced by the next one is still waiting on the reader.
    expect(ownInputOf(asking, { ...asking, pendingInteraction: 'question-8' }, true).own).toBe(false)
  })

  it('treats the first sample as no input', () => {
    expect(ownInputOf(null, { ...settled, pendingInteraction: null }, false).own).toBe(false)
  })
})

/**
 * Two occurrences of one thread (two panes or windows): each a conversation scroll with a transcript and its own
 * composer seat, where the native answer card mounts. The waiting request is shared Session status: it clears in both.
 */
describe('which occurrence answered the waiting request (PR #271 re-review)', () => {
  const QUESTION = 'question:session-1:call-7'
  const asking: OwnInputFacts = { lastKey: 'answer-1', lastIsUser: false, steeringId: null, submissionId: null, pendingInteraction: QUESTION }
  const answered: OwnInputFacts = { ...asking, pendingInteraction: null }
  const watched: Array<() => void> = []

  afterEach(() => {
    for (const off of watched.splice(0)) off()
    cleanup()
    document.body.replaceChildren()
  })

  const occurrence = (): { readonly root: HTMLElement; readonly seat: HTMLElement; readonly answers: LocalAnswers } => {
    const root = document.createElement('div')
    root.setAttribute('data-conversation-scroll', '')
    root.innerHTML =
      '<div data-chat-transcript><p>Reply text</p><button type="button" aria-label="Copy">Copy</button></div>' +
      '<form data-transcript-form><button type="submit">Apply</button></form><div data-composer-seat></div>'
    document.body.append(root)
    const answers = new LocalAnswers()
    watched.push(answers.watch(root))
    return { root, seat: root.querySelector<HTMLElement>('[data-composer-seat]')!, answers }
  }

  /**
   * The native question card's submission markers (dsh-client-ui-user-questions `QuestionComposer`): `busy` disables
   * the header's minimize and close buttons; a refused or failed submit says why in the `role="status"` feedback.
   * Enter in the answer field submits, Shift+Enter breaks a line.
   */
  const questionCard = (seat: HTMLElement, send: () => Promise<void>) => {
    const card = document.createElement('div')
    card.setAttribute('data-question-key', QUESTION)
    card.innerHTML =
      '<section><header><button type="button" aria-expanded="true">Minimize</button><button type="button">Close</button></header>' +
      '<div data-question-scroll><textarea></textarea></div>' +
      '<footer><div role="status"></div><button type="button" data-submit>Submit</button></footer></section>'
    seat.append(card)
    const header = [...card.querySelectorAll<HTMLButtonElement>('header button')]
    const status = card.querySelector('[role="status"]')
    const field = card.querySelector('textarea')
    const submit = (): void => {
      if (field?.value.trim() === '') {
        if (status !== null) status.textContent = 'Answer this question first.'
        return
      }
      for (const button of header) button.disabled = true
      if (status !== null) status.textContent = ''
      void send().catch((cause: unknown) => {
        for (const button of header) button.disabled = false
        if (status !== null) status.textContent = cause instanceof Error ? cause.message : String(cause)
      })
    }
    card.querySelector('[data-submit]')?.addEventListener('click', submit)
    field?.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return
      event.preventDefault()
      submit()
    })
    return { card, field: field!, submitButton: card.querySelector<HTMLButtonElement>('[data-submit]')! }
  }

  /** The native approval card for one waiting approval. */
  const approvalCard = (seat: HTMLElement, pending: Approval, onAllow = pending.answer) =>
    render(
      <ApprovalCard
        requestKey={pending.key}
        title="Run bash?"
        canAnswer={() => pending.answerable}
        onAllow={onAllow}
        onReject={pending.answer}
        t={key => key}
        renderSlot={() => null}
      />,
      { container: seat },
    )

  const follows = (answers: LocalAnswers, previous = asking, current = answered): boolean =>
    ownInputOf(previous, current, answers.answeredHere(previous.pendingInteraction)).own

  it('follows the occurrence whose question card sent the answer, by Enter or by Submit, and only it', async () => {
    const a = occurrence()
    const b = occurrence()
    const here = questionCard(a.seat, () => Promise.resolve())
    questionCard(b.seat, () => Promise.resolve())
    here.field.value = 'Use the staging database'
    here.field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    // The request closes: the card leaves both seats and the shared status clears.
    a.seat.replaceChildren()
    b.seat.replaceChildren()
    expect(follows(a.answers)).toBe(true)
    expect(follows(b.answers)).toBe(false)
    a.answers.settle(null)
    expect(a.answers.answeredHere(QUESTION)).toBe(false)

    // A continued question answers through the Remote path: the card re-arms on success, then the request closes.
    const remote = questionCard(b.seat, () => Promise.resolve())
    remote.field.value = 'Yes'
    remote.submitButton.click()
    await Promise.resolve()
    for (const button of remote.card.querySelectorAll<HTMLButtonElement>('header button')) button.disabled = false
    b.seat.replaceChildren()
    expect(follows(b.answers)).toBe(true)
  })

  it('follows the occurrence whose approval card sent the decision, and only it', () => {
    const a = occurrence()
    const b = occurrence()
    const pending = pendingApproval('approval:1')
    const facts = { ...asking, pendingInteraction: pending.key }
    approvalCard(a.seat, pending)
    const there = approvalCard(b.seat, pending)
    fireEvent.click(there.getByText('allowOnce'))
    cleanup()
    expect(follows(b.answers, facts, { ...facts, pendingInteraction: null })).toBe(true)
    expect(follows(a.answers, facts, { ...facts, pendingInteraction: null })).toBe(false)
  })

  it('does not follow a reader who copied transcript text while another occurrence answered', () => {
    const a = occurrence()
    const b = occurrence()
    questionCard(a.seat, () => Promise.resolve())
    const there = questionCard(b.seat, () => Promise.resolve())
    a.root.querySelector<HTMLButtonElement>('[aria-label="Copy"]')?.click()
    a.root.querySelector('p')?.click()
    there.field.value = 'Yes'
    there.submitButton.click()
    a.seat.replaceChildren()
    b.seat.replaceChildren()
    expect(follows(a.answers)).toBe(false)
    expect(follows(b.answers)).toBe(true)
  })

  it('does not follow a reader whose submit was refused or prevented while another occurrence answered', () => {
    const a = occurrence()
    const b = occurrence()
    const pending = pendingApproval('approval:1')
    const facts = { ...asking, pendingInteraction: pending.key }
    // A transcript form whose handler prevents its submission.
    a.root.querySelector('form')?.addEventListener('submit', event => {
      event.preventDefault()
    })
    a.root.querySelector<HTMLButtonElement>('form button')?.click()
    // An Enter another handler already prevented never reaches the native card's decision.
    const card = approvalCard(a.seat, pending)
    const body = card.container.querySelector<HTMLElement>('[data-approval-scroll]')
    body?.addEventListener('keydown', event => {
      event.preventDefault()
    })
    body?.focus()
    if (body !== null) fireEvent.keyDown(body, { key: 'Enter' })
    expect(pending.answerable).toBe(true)
    fireEvent.click(approvalCard(b.seat, pending).getByText('allowOnce'))
    cleanup()
    expect(follows(a.answers, facts, { ...facts, pendingInteraction: null })).toBe(false)
    expect(follows(b.answers, facts, { ...facts, pendingInteraction: null })).toBe(true)

    // The question card refuses a submit without an answer.
    const refused = questionCard(a.seat, () => Promise.resolve())
    const there = questionCard(b.seat, () => Promise.resolve())
    refused.submitButton.click()
    expect(refused.card.querySelector('[role="status"]')?.textContent).not.toBe('')
    there.field.value = 'Yes'
    there.field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    a.seat.replaceChildren()
    b.seat.replaceChildren()
    expect(follows(a.answers)).toBe(false)
  })

  it('does not follow a reader whose send failed while another occurrence answered', async () => {
    const a = occurrence()
    const b = occurrence()
    const pending = pendingApproval('approval:1')
    const facts = { ...asking, pendingInteraction: pending.key }
    const failing = approvalCard(a.seat, pending, () => Promise.reject(new Error('offline')))
    fireEvent.click(failing.getByText('allowOnce'))
    await act(async () => {
      await Promise.resolve()
    })
    expect(failing.container.querySelector('[data-approval-key]')?.getAttribute('aria-busy')).toBe('false')
    fireEvent.click(approvalCard(b.seat, pending).getByText('allowOnce'))
    cleanup()
    expect(follows(a.answers, facts, { ...facts, pendingInteraction: null })).toBe(false)
    expect(follows(b.answers, facts, { ...facts, pendingInteraction: null })).toBe(true)

    // The question card's failed send re-arms it and says why.
    const failed = questionCard(a.seat, () => Promise.reject(new Error('this question is no longer answerable')))
    const there = questionCard(b.seat, () => Promise.resolve())
    failed.field.value = 'Yes'
    failed.submitButton.click()
    await Promise.resolve()
    await Promise.resolve()
    there.field.value = 'No'
    there.submitButton.click()
    a.seat.replaceChildren()
    b.seat.replaceChildren()
    expect(follows(a.answers)).toBe(false)
    expect(follows(b.answers)).toBe(true)
  })

  it('does not follow a reader who broke a line with Shift+Enter while another occurrence answered', () => {
    const a = occurrence()
    const b = occurrence()
    const typing = questionCard(a.seat, () => Promise.resolve())
    const there = questionCard(b.seat, () => Promise.resolve())
    typing.field.value = 'First line'
    typing.field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }))
    there.field.value = 'Yes'
    there.submitButton.click()
    a.seat.replaceChildren()
    b.seat.replaceChildren()
    expect(follows(a.answers)).toBe(false)
    expect(follows(b.answers)).toBe(true)
  })
})
