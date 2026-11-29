// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { AnswerGestures, ownInputOf, ReadingFollowIntent, type OwnInputFacts } from '../src/native/chat/follow-policy.ts'
import { LocalFollowIntent, ScrollFollow } from '../src/native/chat/use-scroll-follow.ts'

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

  it('follows only the occurrence whose reader answered, not another pane or window on the same thread', () => {
    // Two occurrences of one thread: each a conversation scroll with its own composer seat and answer card.
    const occurrence = () => {
      const root = document.createElement('div')
      root.setAttribute('data-conversation-scroll', '')
      root.innerHTML = '<div data-chat-transcript><p>Reply text</p></div><div data-composer-seat><button type="button">Yes</button><textarea></textarea></div>'
      document.body.append(root)
      return root
    }
    let pending: string | null = 'question-7'
    const asking = { ...settled, pendingInteraction: 'question-7' }
    const answeredState = { ...asking, pendingInteraction: null }
    const answering = occurrence()
    const reading = occurrence()
    const here = new AnswerGestures(() => pending)
    const elsewhere = new AnswerGestures(() => pending)
    const offHere = here.watch(answering)
    const offElsewhere = elsewhere.watch(reading)
    // The other occurrence's reader only reads: a click in its transcript is no answer.
    reading.querySelector('p')?.click()
    answering.querySelector('button')?.click()
    // The shared Session status clears in both at once.
    pending = null
    const follows = (gestures: AnswerGestures) => ownInputOf(asking, answeredState, gestures.answeredHere(asking.pendingInteraction)).own
    expect(follows(here)).toBe(true)
    expect(follows(elsewhere)).toBe(false)
    here.settle(null)
    expect(here.answeredHere('question-7')).toBe(false)

    // A free-text answer submitted with Enter counts as well; a window that saw no gesture never does.
    pending = 'question-8'
    const typed = reading.querySelector('textarea')
    typed?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(elsewhere.answeredHere('question-8')).toBe(true)
    expect(new AnswerGestures(() => pending).answeredHere('question-8')).toBe(false)
    offHere()
    offElsewhere()
    answering.remove()
    reading.remove()
  })
})
