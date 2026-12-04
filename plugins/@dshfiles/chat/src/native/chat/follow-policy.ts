import type { FollowIntent } from './use-scroll-follow.ts'

/**
 * One transcript follow intent: at the tail, or reading a saved position. A reader movement that
 * still awaits interval or scrollend sampling is a pending sample of the same intent, so a
 * published follow state and a pending sample cannot disagree about who owns the scrollport.
 */
export type ReadingPolicy =
  | { readonly kind: 'following'; readonly sample: 'idle' | 'pending' }
  | { readonly kind: 'reading'; readonly sample: 'idle' | 'pending' }

/** Follow intent owned by the Chat reading policy and written through by its scroll controller. */
export class ReadingFollowIntent implements FollowIntent {
  private policy: ReadingPolicy
  // dshfiles: the mounted floor of a bounded transcript window is not the thread's tail while newer rows stay
  // unmounted below it, so reaching it must not follow (nor forget the reading position).
  private newerHidden = false

  constructor(following: boolean) {
    this.policy = { kind: following ? 'following' : 'reading', sample: 'idle' }
  }

  get following(): boolean { return this.policy.kind === 'following' }

  /** @returns whether reader movement awaits interval or scrollend sampling. */
  get pending(): boolean { return this.policy.sample === 'pending' }

  setFollowing(following: boolean): void {
    this.policy = { kind: following && !this.newerHidden ? 'following' : 'reading', sample: this.policy.sample }
  }

  /** @param hidden - whether newer rows stay unmounted below the mounted ones. */
  setNewerHidden(hidden: boolean): void {
    this.newerHidden = hidden
    if (hidden) this.setFollowing(false)
  }

  /** Reader movement became pending; intake and follow tail stay undecided until it settles. */
  beginSample(): void {
    this.policy = { kind: this.policy.kind, sample: 'pending' }
  }

  /** The sample settled, was superseded, or the policy was released for an explicit navigation. */
  endSample(): void {
    this.policy = { kind: this.policy.kind, sample: 'idle' }
  }
}

/** The committed facts that decide whether new content is the reader's own input. */
export interface OwnInputFacts {
  readonly lastKey: string | null
  readonly lastIsUser: boolean
  readonly steeringId: string | null
  readonly submissionId: string | null
  /** Key of the question or approval this thread waits on, if any. */
  readonly pendingInteraction: string | null
}

/**
 * Whether the reader's own input arrived since the last applied facts: a message they sent, a steer, a submission,
 * or (dshfiles, round three F6) an answer to the question the thread waited on. Own input follows the tail, so the
 * reply it starts comes into view as after Send; a question replaced by the next one still waits on the reader.
 * The waiting question is shared Session status: it clears in every window and pane on the thread, so its answer is
 * this reader's input only when they answered it here (see {@link LocalAnswers}).
 * @param previous - facts last applied, or null before the first.
 * @param current - facts of this commit.
 * @param answeredHere - whether this occurrence's reader answered the question `previous` waited on.
 * @returns whether to follow, and whether the input steers or submits.
 */
export function ownInputOf(
  previous: OwnInputFacts | null,
  current: OwnInputFacts,
  answeredHere: boolean,
): { readonly own: boolean; readonly steering: boolean; readonly submission: boolean } {
  const steering = current.steeringId !== null && current.steeringId !== previous?.steeringId
    && current.steeringId !== previous?.submissionId
  const submission = current.submissionId !== null && current.submissionId !== previous?.submissionId
    && current.submissionId !== previous?.steeringId
  const answered = answeredHere && previous !== null && previous.pendingInteraction !== null && current.pendingInteraction === null
  const sent = current.lastIsUser && current.lastKey !== previous?.lastKey
  return { own: sent || steering || submission || answered, steering, submission }
}

/** How one native answer card shows, in its own DOM, that it sent its answer. */
interface AnswerCard {
  readonly selector: string
  readonly key: string
  /** The card sent its answer and waits for the outcome, or for its request to close. */
  readonly sending: (card: Element) => boolean
  /** The send failed: the card is answerable again. */
  readonly failed: (card: Element) => boolean
}

const QUESTION_SENDING = 'header button:disabled'
const ANSWER_CARDS: readonly AnswerCard[] = [
  // dsh-client-ui-approval `ApprovalCard`: `aria-busy` turns true when a decision is sent (past `canAnswer` and a
  // single-flight guard), stays true until the card unmounts, and turns false again when the send fails.
  {
    selector: '[data-approval-key]',
    key: 'data-approval-key',
    sending: card => card.getAttribute('aria-busy') === 'true',
    failed: card => card.getAttribute('aria-busy') === 'false',
  },
  // dsh-client-ui-user-questions `QuestionComposer`: while its `busy` is set (an answer batch or a cancellation went
  // out) the header's minimize and close buttons are disabled, the only header controls that ever are. A refused or
  // incomplete submit never sets `busy`; a failed send clears it and prints the cause in the `role="status"` feedback.
  {
    selector: '[data-question-key]',
    key: 'data-question-key',
    sending: card => card.querySelector(QUESTION_SENDING) !== null,
    failed: card => card.querySelector(QUESTION_SENDING) === null
      && /\S/.test(card.querySelector('[role="status"]')?.textContent ?? ''),
  },
]
const ANY_ANSWER_CARD = ANSWER_CARDS.map(card => card.selector).join(', ')

/**
 * Which waiting questions or approvals this transcript occurrence's reader answered (dshfiles, PR #271 re-review).
 * Each occurrence mounts its own answer card in its composer seat, with its own sending state, so a card of this
 * occurrence that sent its answer is this reader's submission. A copy, a click the card refuses (an incomplete
 * answer, a prevented default), a line break and a failed send never leave a card in that state; another window or
 * pane answering leaves this reader where they are.
 */
export class LocalAnswers {
  private readonly sent = new Set<string>()
  private flush: () => void = () => {}

  /**
   * Watch one occurrence root: its conversation scroll, transcript and composer seat together.
   * @returns the disconnect.
   */
  watch(root: Element): () => void {
    const observer = new MutationObserver((records) => { this.record(records) })
    observer.observe(root, {
      subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-busy', 'disabled'],
    })
    for (const card of root.querySelectorAll(ANY_ANSWER_CARD)) this.inspect(card)
    // The shared status can clear before the observer delivers the card's sending state, so a read takes it first.
    this.flush = () => { this.record(observer.takeRecords()) }
    return () => {
      this.flush()
      observer.disconnect()
      this.flush = () => {}
    }
  }

  /** @returns whether this occurrence's reader sent the answer to `key`. */
  answeredHere(key: string | null): boolean {
    this.flush()
    return key !== null && this.sent.has(key)
  }

  /** Forget answers to requests other than the one waiting now. */
  settle(current: string | null): void {
    this.flush()
    for (const key of this.sent) if (key !== current) this.sent.delete(key)
  }

  private record(records: readonly MutationRecord[]): void {
    const cards = new Set<Element>()
    for (const record of records) {
      const target = record.target instanceof Element ? record.target : record.target.parentElement
      const card = target?.closest(ANY_ANSWER_CARD)
      if (card !== null && card !== undefined) cards.add(card)
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue
        if (node.matches(ANY_ANSWER_CARD)) cards.add(node)
        for (const inner of node.querySelectorAll(ANY_ANSWER_CARD)) cards.add(inner)
      }
    }
    for (const card of cards) this.inspect(card)
  }

  /** A card read after it left the seat keeps the state it had, so a request closed by this send stays sent. */
  private inspect(card: Element): void {
    const kind = ANSWER_CARDS.find(candidate => card.matches(candidate.selector))
    const key = kind === undefined ? null : card.getAttribute(kind.key)
    if (kind === undefined || key === null) return
    if (kind.sending(card)) this.sent.add(key)
    else if (card.isConnected && kind.failed(card)) this.sent.delete(key)
  }
}
