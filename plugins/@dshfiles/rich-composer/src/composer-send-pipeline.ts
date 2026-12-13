import type { BeforeComposerPrompt, ComposerSendInput, ComposerSendPreparer, PreparedComposerSend } from './composer-send.ts'

/** A preparer that takes longer is skipped, so a slow Host never holds a send for long. */
export const PREPARE_TIMEOUT_MS = 8_000

type Source = () => readonly ComposerSendPreparer[]

let source: Source = () => []

const settleWithin = async (
  preparer: ComposerSendPreparer,
  input: ComposerSendInput,
  timeoutMs: number,
): Promise<PreparedComposerSend | undefined> => {
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(timeoutMs)])
  const aborted = new Promise<undefined>(resolve => {
    if (signal.aborted) resolve(undefined)
    signal.addEventListener('abort', () => resolve(undefined), { once: true })
  })
  try {
    return await Promise.race([preparer.prepare({ ...input, signal }), aborted])
  } catch (cause) {
    console.warn(`rich-composer: send preparer ${preparer.id} failed; the message is sent as typed`, cause)
    return undefined
  }
}

/**
 * Runs the {@link ComposerSendPreparers} a new thread's first message passes through. The client entry binds the
 * registry's live list once; the input hub calls {@link ComposerSendPipeline.prepare} from its send path.
 */
export const ComposerSendPipeline = {
  bind: (next: Source): (() => void) => {
    source = next
    return () => {
      if (source === next) source = () => []
    }
  },
  /** Run preparers in order; the send owns the request identity and runs the returned actions. */
  prepare: async (input: ComposerSendInput, timeoutMs = PREPARE_TIMEOUT_MS): Promise<{
    readonly text: string
    readonly beforePrompt: readonly BeforeComposerPrompt[]
    readonly afterAccept: readonly (() => void)[]
  }> => {
    const preparers = [...source()].sort((left, right) => (left.order ?? 100) - (right.order ?? 100))
    let text = input.text
    const beforePrompt: BeforeComposerPrompt[] = []
    const afterAccept: (() => void)[] = []
    for (const preparer of preparers) {
      input.signal.throwIfAborted()
      const prepared = await settleWithin(preparer, { ...input, text }, timeoutMs)
      text = prepared?.text ?? text
      if (prepared?.beforePrompt !== undefined) beforePrompt.push(prepared.beforePrompt)
      if (prepared?.afterAccept !== undefined) afterAccept.push(prepared.afterAccept)
    }
    input.signal.throwIfAborted()
    return { text, beforePrompt, afterAccept }
  },
}
