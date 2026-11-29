/**
 * Answers for a form that is still open on screen. The native answer API takes continued forms only, so the Host joins
 * the answerer waterfall the open tool call waits on instead, and wins that race when an Agent or the Inbox answers
 * first: the card stays answerable for the person until then. Once that answer wins, the request the browser still
 * shows is retracted through the request's own cancellation signal, the one a cancelled turn uses, so no card is left
 * waiting for an answer nobody reads.
 */
import type {} from '@deepseek-ai/dsh-user-questions'
import type { AskUserQuestionAnswer, AskUserQuestionItem, AskUserQuestionRequest } from '@deepseek-ai/dsh-user-questions'
import { HostEvents } from '@dshfiles/dshx/effect'
import { Context, Deferred, Effect, Layer } from 'effect'

/** One open waterfall request an Agent answer may win, with the questions it asked. */
interface WaitingForm {
  readonly questions: readonly AskUserQuestionItem[]
  readonly accepted: Deferred.Deferred<AskUserQuestionAnswer>
}

/** Give the listeners after this one a signal that also aborts once an outside answer won; false when it cannot. */
const attachRetraction = (request: AskUserQuestionRequest, retract: AbortController): boolean => {
  try {
    request.signal = request.signal === undefined ? retract.signal : AbortSignal.any([request.signal, retract.signal])
    return true
  } catch {
    return false
  }
}

/** Abort the retraction: the listeners after this one see their request cancelled, as a cancelled turn does. */
const retractRequest = (retract: AbortController): void => {
  retract.abort(new Error('ask_user_question was answered from outside its thread'))
}

/** What asking to answer an open form did: the answer is in, the batch is refused, or no form waits on that call. */
export type OpenFormOutcome = { readonly kind: 'answered' } | { readonly kind: 'refused'; readonly reason: string } | { readonly kind: 'not-open' }

const waitingKey = (input: { readonly sessionId: string; readonly callId: string }): string => `${input.sessionId}\u001f${input.callId}`

const offeredLabels = (question: AskUserQuestionItem): ReadonlyArray<string> => (question.options ?? []).map(option => option.label)

/**
 * Why an answer batch is not one the form could have taken from a person: one item per question, the asked ids only,
 * offered labels only, one label for a single-select question, and an option or written text for every question.
 * @param input - the questions the form asked, and the batch an Agent wants to submit.
 * @returns the refusal a person's card would have prevented, or undefined when the batch is answerable.
 */
export const openFormRefusal = (input: {
  readonly questions: ReadonlyArray<AskUserQuestionItem>
  readonly answer: AskUserQuestionAnswer
}): string | undefined => {
  const asked = new Map(input.questions.map(question => [question.id, question]))
  if (input.answer.answers.length !== asked.size) {
    return `submit one answer for each of its ${String(asked.size)} question(s): ${[...asked.keys()].join(', ')}`
  }
  const answered = new Set<string>()
  for (const item of input.answer.answers) {
    const question = asked.get(item.id)
    if (question === undefined) return `answer only the questions the form asked: ${[...asked.keys()].join(', ')}`
    if (answered.has(item.id)) return `answer question ${item.id} once`
    answered.add(item.id)
    const offered = offeredLabels(question)
    const unoffered = item.selected.find(label => !offered.includes(label))
    if (unoffered !== undefined) {
      return offered.length === 0
        ? `question ${item.id} offers no option; write its answer with custom text instead of “${unoffered}”`
        : `choose one of the options of question ${item.id} (${offered.join(' | ')}), not “${unoffered}”`
    }
    if (question.multiSelect !== true && item.selected.length > 1) return `question ${item.id} takes one option, not ${String(item.selected.length)}`
    if (item.selected.length === 0 && (item.custom === undefined || item.custom.trim().length === 0)) {
      return `choose an option of question ${item.id} or write its answer with custom text`
    }
  }
  return undefined
}

/**
 * The open forms this Host may answer on behalf of an Agent: `join` wraps one waterfall request and keeps it answerable,
 * `answer` submits a batch to the form waiting on that tool call, validated as the form's own card would validate it.
 */
export class OpenFormAnswers extends Context.Service<
  OpenFormAnswers,
  {
    readonly answer: (input: { readonly sessionId: string; readonly callId: string; readonly answer: AskUserQuestionAnswer }) => Effect.Effect<OpenFormOutcome>
    /** Whether a form of this tool call is open and waits on this Host, so `answer` can reach it. */
    readonly holds: (input: { readonly sessionId: string; readonly callId: string }) => boolean
    /** Race one open request against an Agent answer; the request settles with whichever arrives first. */
    readonly join: (input: {
      readonly request: AskUserQuestionRequest
      readonly forwarded: Effect.Effect<AskUserQuestionAnswer>
    }) => Effect.Effect<AskUserQuestionAnswer>
  }
>()('@dshfiles/agent-questions/OpenFormAnswers') {
  static readonly layer = Layer.effect(
    OpenFormAnswers,
    Effect.sync(() => {
      /** Open forms by the tool call an Agent would name; one entry per live waterfall request. */
      const waiting = new Map<string, WaitingForm>()

      return OpenFormAnswers.of({
        answer: Effect.fn('agent questions open form answer')(function* (input) {
          const key = waitingKey(input)
          const form = waiting.get(key)
          if (form === undefined) return { kind: 'not-open' } satisfies OpenFormOutcome
          const reason = openFormRefusal({ questions: form.questions, answer: input.answer })
          if (reason !== undefined) return { kind: 'refused', reason } satisfies OpenFormOutcome
          // The form takes one answer: keep it out of reach of a second Agent before handing it over.
          waiting.delete(key)
          yield* Deferred.succeed(form.accepted, input.answer)
          return { kind: 'answered' } satisfies OpenFormOutcome
        }),
        holds: input => waiting.has(waitingKey(input)),
        join: Effect.fn('agent questions open form join')(function* (input) {
          const callId = input.request.wait?.callId
          const agent = input.request.agent
          if (callId === undefined || agent === undefined) return yield* input.forwarded
          const key = waitingKey({ sessionId: String(agent.id), callId: String(callId) })
          const accepted = yield* Deferred.make<AskUserQuestionAnswer>()
          const form: WaitingForm = { questions: input.request.questions, accepted }
          const retract = new AbortController()
          const retractable = attachRetraction(input.request, retract)
          waiting.set(key, form)
          // raceFirst, not race: a card that times out, is cancelled or goes away rejects the rest of the chain, and that
          // rejection must reach the Host at once (a timed call then returns pending). `race` waits for a success instead,
          // so the call stayed open forever and its timed-out card had no channel left to submit through.
          const settled = yield* Effect.raceFirst(input.forwarded, Deferred.await(accepted)).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                if (waiting.get(key) === form) waiting.delete(key)
              }),
            ),
          )
          // The outside answer won: retract the browser's request, whose rejection has no reader left.
          if (retractable && (yield* Deferred.isDone(accepted))) retractRequest(retract)
          return settled
        }),
      })
    }),
  )
}

/**
 * Let an Agent answer a form that is still open on screen: the outermost answerer wraps each request, so a batch an
 * Agent submits settles the call while the request is still waiting on its card.
 */
export const openFormAnswerer = Layer.effectDiscard(
  Effect.gen(function* () {
    const answers = yield* OpenFormAnswers
    yield* HostEvents.interceptAsync('user-questions/request', ({ args: [request], next }) => answers.join({ request, forwarded: next }), { prepend: true })
  }),
)
