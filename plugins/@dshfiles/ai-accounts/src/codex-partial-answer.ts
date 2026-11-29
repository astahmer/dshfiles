import { AsyncLocalStorage } from 'node:async_hooks'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import type { openaiCodexProvider } from '@earendil-works/pi-ai/providers/openai-codex'
import * as Schema from 'effect/Schema'
import { AiAccountsSchema } from './effect-schema.js'

type CodexProvider = ReturnType<typeof openaiCodexProvider>
type CodexModel = Parameters<CodexProvider['streamSimple']>[0]
type CodexHistory = Parameters<CodexProvider['streamSimple']>[1]
type LoopContract = typeof import('@dshfiles/agent-loop/codex-partial-answer')

const signatureSchema = Schema.Struct({
  v: Schema.Literal(1),
  id: Schema.String.check(Schema.isPattern(/^msg_[A-Za-z0-9_-]{1,60}$/u)),
  phase: Schema.Literal('partial_answer'),
})
const terminalCueSchema = Schema.Struct({
  type: Schema.Literal('response.completed'),
  response: Schema.Struct({ status: Schema.Literal('completed'), end_turn: Schema.Literal(false) }),
})
const payloadSchema = Schema.StructWithRest(Schema.Struct({ input: Schema.Array(Schema.Unknown) }), [Schema.Record(Schema.String, Schema.Unknown)])
type CodexPayload = typeof payloadSchema.Type

/** Pi-Ai 1.6 keeps the signature but its replay parser omits `partial_answer`. Restore only attested, same-route IDs. */
function restorePhase(payload: CodexPayload, model: CodexModel, history: CodexHistory): CodexPayload {
  const partialIds = new Set<string>()
  for (const message of history.messages) {
    if (message.role !== 'assistant' || message.api !== model.api || message.provider !== model.provider || message.model !== model.id) continue
    for (const block of message.content) {
      if (block.type !== 'text' || block.textSignature === undefined || block.textSignature.length > 256) continue
      let signature: unknown
      try {
        signature = JSON.parse(block.textSignature)
      } catch {
        continue
      }
      const decoded = AiAccountsSchema.decodeResult(signatureSchema, signature)
      if (decoded._tag === 'Success') partialIds.add(decoded.success.id)
    }
  }
  if (partialIds.size === 0) return payload
  return {
    ...payload,
    input: payload.input.map(item => {
      if (
        typeof item !== 'object' ||
        item === null ||
        !('type' in item) ||
        item.type !== 'message' ||
        !('role' in item) ||
        item.role !== 'assistant' ||
        !('id' in item) ||
        typeof item.id !== 'string' ||
        !partialIds.has(item.id) ||
        ('phase' in item && item.phase !== undefined)
      )
        return item
      return { ...item, phase: 'partial_answer' }
    }),
  }
}

export async function loadCodexPartialAnswerLoop(): Promise<LoopContract | undefined> {
  try {
    return await import('@dshfiles/agent-loop/codex-partial-answer')
  } catch (error: unknown) {
    // AI Accounts also runs with the stock loop or an older owned loop.
    if (error instanceof Error && 'code' in error && (error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED' || error.code === 'ERR_MODULE_NOT_FOUND')) return undefined
    throw error
  }
}

/** Request-local observation only: no alternate transport, retry, credential or durable state. */
export class CodexPartialAnswers {
  private readonly attempts = new AsyncLocalStorage<{ readonly signal: AbortSignal; partial: boolean }>()

  constructor(
    private readonly loop: LoopContract | undefined,
    private readonly readLimit: () => number,
  ) {}

  wrapProvider(upstream: CodexProvider): CodexProvider {
    return {
      ...upstream,
      streamSimple: (model, context, options) => {
        const attempt = this.attempts.getStore()
        // This sees the rewritten wire model (e.g. Reserve), not the user's selected alias.
        const loop = this.loop
        if (attempt === undefined || loop === undefined || model.api !== 'openai-codex-responses') {
          return upstream.streamSimple(model, context, options)
        }
        // Check after Pi-Ai's asynchronous payload hook, at its existing fetch handoff.
        // A Reserve rewrite cannot bypass a fence on a step already authorized by Terra.
        const guardedOptions = loop.CodexPartialAnswerCue.hasCodexPartialAnswerDispatchFence(attempt.signal)
          ? {
              ...options,
              fetch: ((input, init) => {
                if (!loop.CodexPartialAnswerCue.checkCodexPartialAnswerDispatch(attempt.signal)) throw new Error('Codex partial-answer follow-up was revoked')
                return (options?.fetch ?? globalThis.fetch)(input, init)
              }) satisfies typeof fetch,
            }
          : options
        if (model.id !== loop.CODEX_PARTIAL_ANSWER_MODEL) return upstream.streamSimple(model, context, guardedOptions)
        return upstream.streamSimple(model, context, {
          ...guardedOptions,
          onPayload: async (payload, currentModel) => {
            const transformed = (await options?.onPayload?.(payload, currentModel)) ?? payload
            if (this.readLimit() === 0) return transformed
            const decoded = AiAccountsSchema.decodeResult(payloadSchema, transformed)
            return decoded._tag === 'Success' ? restorePhase(decoded.success, model, context) : transformed
          },
          onProviderStreamEvent: async (event, currentModel) => {
            await options?.onProviderStreamEvent?.(event, currentModel)
            if (AiAccountsSchema.decodeResult(terminalCueSchema, event)._tag === 'Success') attempt.partial = true
          },
        })
      },
    }
  }

  wrapStream(signal: AbortSignal | undefined, stream: AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk> {
    const loop = this.loop
    if (
      loop === undefined ||
      !loop.CodexPartialAnswerCue.canObserveCodexPartialAnswer(signal) ||
      (this.readLimit() === 0 && !loop.CodexPartialAnswerCue.hasCodexPartialAnswerDispatchFence(signal))
    )
      return stream
    return this.observe(signal, stream, loop)
  }

  private async *observe(signal: AbortSignal, stream: AsyncIterable<StreamChunk>, loop: LoopContract): AsyncIterable<StreamChunk> {
    const attempt = { signal, partial: false }
    const iterator = this.attempts.run(attempt, () => stream[Symbol.asyncIterator]())
    try {
      while (true) {
        const next = await this.attempts.run(attempt, () => iterator.next())
        if (next.done) return
        const chunk = next.value
        if (attempt.partial && chunk.type === 'finish' && chunk.reason.kind === 'stop')
          loop.CodexPartialAnswerCue.markCodexPartialAnswer(signal, chunk.reason, this.readLimit)
        yield chunk
      }
    } finally {
      if (iterator.return !== undefined) await this.attempts.run(attempt, () => iterator.return?.())
    }
  }
}
