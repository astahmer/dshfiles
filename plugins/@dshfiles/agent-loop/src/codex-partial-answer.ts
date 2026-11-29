import type { FinishReason } from '@deepseek-ai/dsh-llm'

export const CODEX_PARTIAL_ANSWER_MODEL = 'gpt-6.1-terra'
export const MAX_CODEX_PARTIAL_ANSWER_FOLLOWUPS = 2

// Live Host-only handshake. An SDK observer cannot enable a different loop or
// resurrect a cue from durable history. Both Host bundles import this subpath.
const consumers = new WeakMap<AbortSignal, { beforeSend?: () => boolean }>()
const cues = new WeakMap<FinishReason, { signal: AbortSignal; readLimit: () => number }>()

export function beginCodexPartialAnswerAttempt(signal: AbortSignal, beforeSend?: () => boolean): () => void {
  consumers.set(signal, beforeSend === undefined ? {} : { beforeSend })
  return () => {
    consumers.delete(signal)
  }
}

export function canObserveCodexPartialAnswer(signal: AbortSignal | undefined): signal is AbortSignal {
  return signal !== undefined && !signal.aborted && consumers.has(signal)
}

export function hasCodexPartialAnswerDispatchFence(signal: AbortSignal): boolean {
  return consumers.get(signal)?.beforeSend !== undefined
}

export function checkCodexPartialAnswerDispatch(signal: AbortSignal): boolean {
  signal.throwIfAborted()
  return consumers.get(signal)?.beforeSend?.() ?? false
}

export function markCodexPartialAnswer(signal: AbortSignal, finish: FinishReason, readLimit: () => number): void {
  if (finish.kind === 'stop' && canObserveCodexPartialAnswer(signal)) cues.set(finish, { signal, readLimit })
}

export function takeCodexPartialAnswer(signal: AbortSignal, finish: FinishReason): (() => number) | undefined {
  const cue = cues.get(finish)
  if (cue?.signal !== signal) return undefined
  cues.delete(finish)
  return cue.readLimit
}
