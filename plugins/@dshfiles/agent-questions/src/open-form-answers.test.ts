import type { AskUserQuestionAnswer, AskUserQuestionItem, AskUserQuestionRequest } from '@deepseek-ai/dsh-user-questions'
import { Deferred, Effect, Fiber } from 'effect'
import { describe, expect, it } from 'vitest'
import { OpenFormAnswers, openFormRefusal } from './open-form-answers.js'

const questions: ReadonlyArray<AskUserQuestionItem> = [
  { id: 'deploy', question: 'Deploy now?', options: [{ label: 'Deploy' }, { label: 'Wait' }] },
  { id: 'why', question: 'Which reason?' },
]

const batch = (answers: AskUserQuestionAnswer['answers']): AskUserQuestionAnswer => ({ answers })

const accepted = batch([
  { id: 'deploy', selected: ['Wait'] },
  { id: 'why', selected: [], custom: 'the release notes are stale' },
])

const request = (callId: string): AskUserQuestionRequest =>
  // SAFETY: a test fixture: joining a request reads only its timed call identity and its owning Session id.
  ({ questions, wait: { callId }, agent: { id: 'session-child' } }) as unknown as AskUserQuestionRequest

/** One form nobody else answers: the card's own waterfall stays pending until the test settles it. */
const openForm = (callId: string) =>
  Effect.gen(function* () {
    const card = yield* Deferred.make<AskUserQuestionAnswer>()
    const answers = yield* OpenFormAnswers
    const joined = yield* Effect.forkChild(answers.join({ request: request(callId), forwarded: Deferred.await(card) }))
    yield* Effect.yieldNow
    return { answers, card, joined }
  })

describe('an open question form takes an Agent answer', () => {
  it('refuses a batch a person could not have submitted from the card', () => {
    const refusal = (answer: AskUserQuestionAnswer) => openFormRefusal({ questions, answer })
    expect(refusal(accepted)).toBeUndefined()
    expect(refusal(batch([{ id: 'deploy', selected: ['Wait'] }]))).toContain('one answer for each of its 2 question(s): deploy, why')
    expect(
      refusal(
        batch([
          { id: 'deploy', selected: ['Wait'] },
          { id: 'deploy', selected: ['Deploy'] },
        ]),
      ),
    ).toContain('answer question deploy once')
    expect(
      refusal(
        batch([
          { id: 'deploy', selected: ['Wait'] },
          { id: 'ship', selected: [] },
        ]),
      ),
    ).toContain('answer only the questions the form asked: deploy, why')
    expect(
      refusal(
        batch([
          { id: 'deploy', selected: ['Deploy it'] },
          { id: 'why', selected: [], custom: 'x' },
        ]),
      ),
    ).toContain('choose one of the options of question deploy (Deploy | Wait), not “Deploy it”')
    expect(
      refusal(
        batch([
          { id: 'deploy', selected: ['Deploy', 'Wait'] },
          { id: 'why', selected: [], custom: 'x' },
        ]),
      ),
    ).toContain('question deploy takes one option, not 2')
    expect(
      refusal(
        batch([
          { id: 'deploy', selected: [] },
          { id: 'why', selected: [], custom: 'x' },
        ]),
      ),
    ).toContain('choose an option of question deploy or write its answer')
  })

  it('settles the open form with the Agent batch, and no second answer reaches it', async () => {
    const outcome = await Effect.gen(function* () {
      const { answers, card, joined } = yield* openForm('call-1')
      const first = yield* answers.answer({ sessionId: 'session-child', callId: 'call-1', answer: accepted })
      const second = yield* answers.answer({ sessionId: 'session-child', callId: 'call-1', answer: accepted })
      // The card the person holds stays pending; the settled call is what closes it in the UI.
      const cardStillWaits = !(yield* Deferred.isDone(card))
      return { first, second, settled: yield* Fiber.join(joined), cardStillWaits }
    }).pipe(Effect.provide(OpenFormAnswers.layer), Effect.runPromise)
    expect(outcome.first).toEqual({ kind: 'answered' })
    expect(outcome.second).toEqual({ kind: 'not-open' })
    expect(outcome.settled).toEqual(accepted)
    expect(outcome.cardStillWaits).toBe(true)
  })

  it('holds an open form until it settles, and retracts the request the browser shows once an outside answer wins', async () => {
    const outcome = await Effect.gen(function* () {
      const answers = yield* OpenFormAnswers
      const turn = new AbortController()
      const held: AskUserQuestionRequest = { ...request('call-4'), signal: turn.signal }
      const card = yield* Deferred.make<AskUserQuestionAnswer>()
      const joined = yield* Effect.forkChild(answers.join({ request: held, forwarded: Deferred.await(card) }))
      yield* Effect.yieldNow
      const heldBefore = answers.holds({ sessionId: 'session-child', callId: 'call-4' })
      const browserSignal = held.signal
      const abortedBefore = browserSignal?.aborted
      const first = yield* answers.answer({ sessionId: 'session-child', callId: 'call-4', answer: accepted })
      const settled = yield* Fiber.join(joined)
      return {
        heldBefore,
        heldAfter: answers.holds({ sessionId: 'session-child', callId: 'call-4' }),
        abortedBefore,
        abortedAfter: browserSignal?.aborted,
        turnAborted: turn.signal.aborted,
        first,
        settled,
      }
    }).pipe(Effect.provide(OpenFormAnswers.layer), Effect.runPromise)
    expect(outcome).toEqual({
      heldBefore: true,
      heldAfter: false,
      abortedBefore: false,
      abortedAfter: true,
      turnAborted: false,
      first: { kind: 'answered' },
      settled: accepted,
    })
  })

  it('leaves the browser request alone when the card answers first', async () => {
    const outcome = await Effect.gen(function* () {
      const answers = yield* OpenFormAnswers
      const held = request('call-5')
      const card = yield* Deferred.make<AskUserQuestionAnswer>()
      const joined = yield* Effect.forkChild(answers.join({ request: held, forwarded: Deferred.await(card) }))
      yield* Effect.yieldNow
      yield* Deferred.succeed(card, accepted)
      const settled = yield* Fiber.join(joined)
      return { settled, aborted: held.signal?.aborted }
    }).pipe(Effect.provide(OpenFormAnswers.layer), Effect.runPromise)
    expect(outcome).toEqual({ settled: accepted, aborted: false })
  })

  it('keeps the form open when the batch is refused, so a corrected answer still lands', async () => {
    const outcome = await Effect.gen(function* () {
      const { answers, joined } = yield* openForm('call-2')
      const refused = yield* answers.answer({ sessionId: 'session-child', callId: 'call-2', answer: batch([{ id: 'deploy', selected: ['Nope'] }]) })
      const corrected = yield* answers.answer({ sessionId: 'session-child', callId: 'call-2', answer: accepted })
      return { refused, corrected, settled: yield* Fiber.join(joined) }
    }).pipe(Effect.provide(OpenFormAnswers.layer), Effect.runPromise)
    expect(outcome.refused.kind).toBe('refused')
    expect(outcome.corrected).toEqual({ kind: 'answered' })
    expect(outcome.settled).toEqual(accepted)
  })

  it('lets the card win, and closes the Agent path once the person answered', async () => {
    const outcome = await Effect.gen(function* () {
      const { answers, card, joined } = yield* openForm('call-3')
      const fromTheCard = batch([{ id: 'deploy', selected: ['Deploy'] }])
      yield* Deferred.succeed(card, fromTheCard)
      const settled = yield* Fiber.join(joined)
      const late = yield* answers.answer({ sessionId: 'session-child', callId: 'call-3', answer: accepted })
      return { settled, late }
    }).pipe(Effect.provide(OpenFormAnswers.layer), Effect.runPromise)
    expect(outcome.settled).toEqual(batch([{ id: 'deploy', selected: ['Deploy'] }]))
    expect(outcome.late).toEqual({ kind: 'not-open' })
  })

  it('passes the card timing out to the Host at once, so the timed call returns pending instead of waiting forever', async () => {
    const timedOut = Object.assign(new Error('ask_user_question timed out before the user answered'), { name: 'UserQuestionError', code: 'ASK_TIMED_OUT' })
    const outcome = await Effect.gen(function* () {
      const { answers, card, joined } = yield* openForm('call-4')
      // dshx hands the rest of the waterfall over as `Effect.promise`: the card's rejection arrives as a defect.
      yield* Deferred.die(card, timedOut)
      yield* Effect.yieldNow
      yield* Effect.yieldNow
      const settled = yield* Fiber.await(joined).pipe(Effect.timeoutOption('1 second'))
      const late = yield* answers.answer({ sessionId: 'session-child', callId: 'call-4', answer: accepted })
      return { settled, late }
    }).pipe(Effect.provide(OpenFormAnswers.layer), Effect.runPromise)
    expect(outcome.settled._tag).toBe('Some')
    expect(outcome.late).toEqual({ kind: 'not-open' })
  })

  it('says whether a form waits on this Host for an answer', async () => {
    const outcome = await Effect.gen(function* () {
      const { answers } = yield* openForm('call-5')
      return { open: answers.holds({ sessionId: 'session-child', callId: 'call-5' }), other: answers.holds({ sessionId: 'session-child', callId: 'call-x' }) }
    }).pipe(Effect.provide(OpenFormAnswers.layer), Effect.runPromise)
    expect(outcome).toEqual({ open: true, other: false })
  })

  it('reports a form that is not waiting on this Host', async () => {
    const outcome = await Effect.gen(function* () {
      const answers = yield* OpenFormAnswers
      return yield* answers.answer({ sessionId: 'session-child', callId: 'call-gone', answer: accepted })
    }).pipe(Effect.provide(OpenFormAnswers.layer), Effect.runPromise)
    expect(outcome).toEqual({ kind: 'not-open' })
  })

  it('forwards a request no Agent answer can name, so a blocking question stays on its card', async () => {
    const outcome = await Effect.gen(function* () {
      const answers = yield* OpenFormAnswers
      const untimed: AskUserQuestionRequest = { questions: [...questions] }
      return yield* answers.join({ request: untimed, forwarded: Effect.succeed(accepted) })
    }).pipe(Effect.provide(OpenFormAnswers.layer), Effect.runPromise)
    expect(outcome).toEqual(accepted)
  })
})
