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

  constructor(following: boolean) {
    this.policy = { kind: following ? 'following' : 'reading', sample: 'idle' }
  }

  get following(): boolean { return this.policy.kind === 'following' }

  /** @returns whether reader movement awaits interval or scrollend sampling. */
  get pending(): boolean { return this.policy.sample === 'pending' }

  setFollowing(following: boolean): void {
    this.policy = { kind: following ? 'following' : 'reading', sample: this.policy.sample }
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
 * this reader's input only when they answered it here (see {@link AnswerGestures}).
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

const ANSWER_CONTROL = [
  'button', 'a[href]', 'input', 'textarea', 'select', '[contenteditable="true"]',
  '[role="button"]', '[role="option"]', '[role="radio"]', '[role="checkbox"]', '[role="menuitem"]', '[role="menuitemradio"]',
].join(', ')
const TEXT_ENTRY = 'input, textarea, [contenteditable="true"]'

/**
 * Which waiting question this transcript occurrence's reader answered (dshfiles, PR #271 review). The answer card sits
 * in the occurrence's own conversation (its composer seat), so a control activated there while a question waits marks
 * that question as answered here; another window or pane answering it leaves this reader where they are.
 */
export class AnswerGestures {
  private answered: string | null = null

  /** @param pending - the question this occurrence waits on now. */
  constructor(private readonly pending: () => string | null) {}

  /**
   * Watch one occurrence root: its conversation scroll, transcript and composer seat together.
   * @returns the disconnect.
   */
  watch(root: Element): () => void {
    const mark = (event: Event): void => {
      const target = event.target
      if (!(target instanceof Element)) return
      const activated = event.type === 'click'
        ? target.closest(ANSWER_CONTROL) !== null
        : event instanceof KeyboardEvent && event.key === 'Enter' && !event.isComposing && target.closest(TEXT_ENTRY) !== null
      if (activated) this.answered = this.pending() ?? this.answered
    }
    root.addEventListener('click', mark, true)
    root.addEventListener('keydown', mark, true)
    return () => {
      root.removeEventListener('click', mark, true)
      root.removeEventListener('keydown', mark, true)
    }
  }

  /** @returns whether this occurrence's reader answered `key`. */
  answeredHere(key: string | null): boolean {
    return key !== null && this.answered === key
  }

  /** Forget an answer once its question is no longer the one waiting. */
  settle(current: string | null): void {
    if (this.answered !== current) this.answered = null
  }
}
