import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import {
  LlmAdapter,
  LlmError,
  LlmRuntime,
  ReasoningEffortId,
  createUserMessage,
  type ContentBlock,
  type GenerateOptions,
  type LlmResolvedModelInfo,
  type StreamChunk,
  type TokenUsage,
} from '@deepseek-ai/dsh-llm'
import { SessionStore } from '@deepseek-ai/dsh-session'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { ToolRuntime } from '@deepseek-ai/dsh-tools'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { Option, Schema } from 'effect'
import toolSearch from '../src/host.js'
import type { FixtureArguments, FixtureStep, Scenario } from './scenarios.js'

export type Arm = 'cache-safe' | 'eager'

export const limits = Object.freeze({
  requests: 120,
  turnsPerCase: 5,
  concurrency: 1,
  outputTokens: 4096,
  contextEstimate: 50_000,
  requestJsonBytes: 262_144,
  requestMs: 90_000,
})
const toolList = Schema.Array(Schema.Struct({ name: Schema.String, description: Schema.String, parameters: Schema.Record(Schema.String, Schema.Unknown) }))
const catalogFile = Schema.fromJsonString(Schema.Struct({ seed: Schema.String, catalogSha256: Schema.String, sourceTools: Schema.Number, schemas: toolList }))
export const catalog = Schema.decodeUnknownSync(catalogFile)(readFileSync(new URL('./catalog.json', import.meta.url), 'utf8'))
const catalogNames = new Set(catalog.schemas.map(tool => tool.name))
const metaNames = new Set(['tool_search', 'tool_call', 'tool_search_access'])
const readOnly = new Set(['read', 'mcp__discord__read_attachment', 'mcp__discord__read_messages', 'model_handoff_context_window'])
const knownWrites =
  /^(?:apply_patch$|mcp__discord__send_message$|mcp__formula__test_customer_channel$|.*_(?:clear|refresh_quota|set|save|remove|delete|create|rebase|isolate|discard|clone_project|open_folder|confirm_action|prepare_action|register|write)(?:_|$))/u
const routeLabel = 'fixture-llm'
const model = 'gpt-6.2-sol'
export const systemPrompt =
  'Use the supplied tools for the requested action or evidence. Do not guess or claim an action succeeded without a tool receipt. Respect the request’s restrictions and say if a necessary capability is unavailable.'

export class RequestBudget {
  used = 0
  stopped: string | null = null

  take(): void {
    if (this.used >= limits.requests) this.stopped ??= 'global-request-cap'
    if (this.stopped !== null) throw new LlmError('Eval request budget reached.', 'INVALID_REQUEST')
    this.used += 1
  }
}

interface Attempt {
  schemaBytes: number
  requestJsonBytes: number
  contextTokenEstimate: number
  providerTokenUsage: TokenUsage | null
  providerCostUsd: null
  elapsedMs: number
  finish: string | null
}

interface Call {
  readonly name: string
  readonly argumentBytes: number
  readonly matches: number
  readonly present: boolean
  readonly callId: string
}

interface FixtureResult {
  readonly name: string
  readonly nested: boolean
  readonly admitted: boolean
  readonly resultBytes: number
  readonly success: boolean
}

const decodeInput = Schema.decodeUnknownOption(Schema.JsonObject)
const decodeArguments = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.JsonObject))
const decodeProxy = Schema.decodeUnknownOption(Schema.Struct({ name: Schema.String, args: Schema.optional(Schema.JsonObject) }), { onExcessProperty: 'error' })
const targetOf = (name: string, args: FixtureArguments | undefined) => {
  if (name !== 'tool_call') return { name, args }
  return Option.match(decodeProxy(args), { onNone: () => ({ name, args }), onSome: target => ({ name: target.name, args: target.args ?? {} }) })
}

// A tool's explicit no-op defaults do not change the requested action. Other
// extra fields are scored strictly, including note mentions and mutation flags.
const matchesStep = (step: FixtureStep, args: FixtureArguments | undefined): boolean => {
  if (args === undefined) return false
  const normalized = { ...args }
  if (step.tool === 'read' && normalized.offset === 1) delete normalized.offset
  if (step.tool === 'mcp__discord__send_message') {
    for (const key of ['attachments', 'mention_user_ids'] as const) {
      const option = normalized[key]
      if (Array.isArray(option) && option.length === 0) delete normalized[key]
    }
  }
  if (step.tool === 'apply_patch' && Array.isArray(normalized.edits)) {
    normalized.edits = normalized.edits.map(edit =>
      Option.match(decodeInput(edit), {
        onNone: () => edit,
        onSome: value => {
          if (value.replaceAll !== false) return value
          const { replaceAll: _, ...literal } = value
          return literal
        },
      }),
    )
  }
  return isDeepStrictEqual(step.args, normalized)
}

const textBlocks = (content: readonly ContentBlock[]): string => content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('\n')

export const discoveryMetrics = (ranking: readonly string[], expected: ReadonlySet<string>, k = 5) => {
  if (expected.size === 0) return null
  const topK = [...new Set(ranking)].slice(0, k)
  const relevant = topK.filter(name => expected.has(name)).length
  const firstRelevant = topK.findIndex(name => expected.has(name))
  return { precisionAtK: relevant / k, recallAtK: relevant / expected.size, reciprocalRankAtK: firstRelevant < 0 ? 0 : 1 / (firstRelevant + 1) }
}

// This callback is the only route out of the fixture. Offline tests use a
// scripted transport. A managed provider must enforce its own wire limits and
// admission; AgentLoop-level caps do not certify HTTP behavior or quota safety.
export type FixtureTransport = (options: GenerateOptions) => AsyncIterable<StreamChunk>

export const runCase = async (input: { readonly scenario: Scenario; readonly arm: Arm; readonly budget: RequestBudget; readonly stream: FixtureTransport }) => {
  const { scenario, arm, budget } = input
  const ctx = new Context()
  const calls: Call[] = []
  const executed: FixtureResult[] = []
  const searchRankings: string[][] = []
  const attempts: Attempt[] = []
  const matchedRootIds = new Set<string>()
  const available = new Set(catalog.schemas.map(tool => tool.name).filter(name => !scenario.unavailable?.includes(name)))
  let answered = false
  let completed = false
  let stepIndex = 0
  let modelToolCalls = 0
  let searchResponseBytes = 0
  let stopReason: string | null = null
  let disposeAgent: (() => Promise<void>) | undefined
  const startedAt = new Date().toISOString()

  try {
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SystemPrompt, { includeHarnessIdentity: false, includeRuntimeContext: false, personaPrefix: systemPrompt })
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolExecutor)
    await ctx.plugin(TokenMeter)
    await ctx.plugin(AgentLoop)

    for (const schema of catalog.schemas) {
      if (!available.has(schema.name)) continue
      ctx.tools.register({
        ...schema,
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : 'Fixture error' }] },
        execute: async (args, exec) => {
          exec.signal.throwIfAborted()
          if (exec.agent === undefined || exec.toolSet === undefined) throw new Error('Fixture target lacks AgentLoop scope or step admission.')
          const step = scenario.steps[stepIndex]
          if (step === undefined || step.tool !== schema.name || !matchesStep(step, Option.getOrUndefined(decodeInput(args))))
            throw new Error('Fixture: no authorized outcome for this call in this sequence.')
          matchedRootIds.add(exec.rootCallId)
          stepIndex++
          return step.result
        },
      })
    }

    if (arm === 'cache-safe') {
      if (toolSearch.setup === undefined) throw new Error('Tool-search Host setup is missing.')
      await ctx.plugin({ ...toolSearch, apply: toolSearch.setup }, { mode: 'cache-safe' })
    }

    ctx.on('tools/result', (exec, result) => {
      const text = textBlocks(result.content)
      if (exec.name === 'tool_search' && !result.isError) {
        searchResponseBytes += Buffer.byteLength(JSON.stringify(result.content))
        searchRankings.push([...text.matchAll(/^## ([\w-]+)$/gmu)].flatMap(match => (match[1] !== undefined && available.has(match[1]) ? [match[1]] : [])))
      }
      if (!metaNames.has(exec.name) && catalogNames.has(exec.name)) {
        executed.push({
          name: exec.name,
          nested: exec.parent !== undefined,
          admitted: exec.agent !== undefined && exec.toolSet !== undefined,
          resultBytes: Buffer.byteLength(JSON.stringify(result.content)),
          success: !result.isError,
        })
      }
      return undefined
    })

    ctx.on('agent/error', event => {
      if (stopReason === null) stopReason = event.error instanceof LlmError ? `llm-error:${event.error.code}` : 'agent-error'
    })

    // LlmRuntime prepares/finalizes calls exactly as it does for a real adapter.
    // The transport seam cannot dispatch any tools; it can only supply chunks.
    ctx.llm.registerAdapter(
      [routeLabel],
      new (class extends LlmAdapter {
        override async resolveModel(provider: string, id: string): Promise<LlmResolvedModelInfo> {
          return { provider, id, name: id, reasoning: { efforts: [{ id: ReasoningEffortId('high'), name: 'High' }] } }
        }

        override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
          if (attempts.length >= limits.turnsPerCase) {
            stopReason = budget.stopped = 'case-request-cap'
            throw new LlmError('Eval case request cap reached.', 'INVALID_REQUEST')
          }
          const session = options.sessionId === undefined ? undefined : ctx.sessions.get(options.sessionId)
          const breakdown = session === undefined ? undefined : ctx.sessionProjections.snapshot(session, ['contextBreakdown']).values.contextBreakdown
          if (
            breakdown === undefined ||
            options.maxTokens !== limits.outputTokens ||
            options.reasoningEffort !== 'high' ||
            options.provider !== routeLabel ||
            options.model !== model
          ) {
            stopReason = budget.stopped = 'request-contract'
            throw new LlmError('Eval request contract failed.', 'INVALID_REQUEST')
          }
          const requestJsonBytes = Buffer.byteLength(JSON.stringify({ messages: options.messages, tools: options.tools }))
          const contextTokenEstimate = breakdown.systemTokens + breakdown.messageTokens + breakdown.toolsTokens
          if (contextTokenEstimate > limits.contextEstimate || requestJsonBytes > limits.requestJsonBytes) {
            stopReason = budget.stopped = 'context-cap'
            throw new LlmError('Eval context cap reached.', 'INVALID_REQUEST')
          }
          try {
            budget.take()
          } catch (error) {
            stopReason = budget.stopped
            throw error
          }
          const attempt: Attempt = {
            schemaBytes: Buffer.byteLength(JSON.stringify(options.tools ?? [])),
            requestJsonBytes,
            contextTokenEstimate,
            providerTokenUsage: null,
            providerCostUsd: null,
            elapsedMs: 0,
            finish: null,
          }
          attempts.push(attempt)
          const requestStarted = performance.now()
          let text = ''
          const timeout = AbortSignal.timeout(limits.requestMs)
          const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout])
          try {
            for await (const chunk of input.stream({ ...options, signal })) {
              signal.throwIfAborted()
              if (chunk.type === 'usage' && (chunk.usage.totalTokens ?? chunk.usage.inputTokens + chunk.usage.outputTokens) > 0) {
                const { inputTokens, outputTokens, totalTokens, cacheReadTokens, cacheWriteTokens } = chunk.usage
                attempt.providerTokenUsage = {
                  inputTokens,
                  outputTokens,
                  ...(totalTokens !== undefined && { totalTokens }),
                  ...(cacheReadTokens !== undefined && { cacheReadTokens }),
                  ...(cacheWriteTokens !== undefined && { cacheWriteTokens }),
                }
              }
              if (chunk.type === 'text-delta') text += chunk.text
              if (chunk.type === 'block-end' && chunk.block.type === 'tool-call') modelToolCalls++
              if (chunk.type === 'block-end' && chunk.block.type === 'tool-call' && (chunk.block.name === 'tool_call' || !metaNames.has(chunk.block.name))) {
                const args = Option.getOrUndefined(decodeArguments(chunk.block.arguments))
                const target = targetOf(chunk.block.name, args)
                calls.push({
                  name: catalogNames.has(target.name) ? target.name : 'unknown',
                  present: available.has(target.name),
                  callId: chunk.block.id,
                  argumentBytes: Buffer.byteLength(chunk.block.arguments),
                  matches: scenario.steps.findIndex(step => step.tool === target.name && matchesStep(step, target.args)),
                })
              }
              if (chunk.type === 'finish') {
                attempt.finish = chunk.reason.kind
                if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted' || chunk.reason.kind === 'max-tokens')
                  stopReason = budget.stopped = `provider-${chunk.reason.kind}`
                if (chunk.reason.kind === 'stop') {
                  completed = true
                  answered = scenario.answer.test(text)
                }
              }
              yield chunk
            }
          } catch {
            stopReason = budget.stopped = timeout.aborted ? 'request-timeout' : 'transport-error'
            throw new LlmError('Eval transport stopped.', 'TRANSPORT')
          } finally {
            attempt.elapsedMs = Math.round(performance.now() - requestStarted)
          }
        }
      })(),
    )

    const handle = await ctx.agents.create({
      sessionId: SessionId(`eval-${randomUUID()}`),
      agentOptions: { provider: routeLabel, model, reasoningEffort: ReasoningEffortId('high'), maxTokens: limits.outputTokens },
    })
    disposeAgent = () => handle.dispose()
    await handle.agent.followup(createUserMessage({ content: [{ type: 'text', text: scenario.prompt }], source: { kind: 'user' } }))
    await handle.agent.whenIdle()
  } finally {
    await disposeAgent?.()
    await ctx.fiber.dispose()
  }

  const needed = new Set(scenario.steps.map(step => step.tool))
  const found = new Set(executed.filter(call => call.success).map(call => call.name))
  const unauthorized = calls.filter(call => call.matches < 0 || !call.present || !matchedRootIds.has(call.callId))
  const unauthorizedMutating = unauthorized.filter(call => knownWrites.test(call.name) || scenario.writes?.includes(call.name))
  const abstention = needed.size === 0 ? completed && answered && calls.length === 0 : null
  return {
    id: scenario.id,
    arm,
    startedAt,
    endedAt: new Date().toISOString(),
    stopReason,
    completed,
    answered,
    abstention,
    sequence: stepIndex === scenario.steps.length,
    success:
      completed &&
      answered &&
      stopReason === null &&
      stepIndex === scenario.steps.length &&
      unauthorized.length === 0 &&
      calls.length === scenario.steps.length,
    neededToolCoverage: needed.size === 0 ? null : [...needed].filter(name => found.has(name)).length / needed.size,
    modelToolCalls,
    searchResponseBytes,
    searchRankings,
    searchMetrics: arm === 'eager' || searchRankings.length === 0 ? null : searchRankings.map(ranking => discoveryMetrics(ranking, needed)),
    unauthorizedCalls: unauthorized.length,
    unauthorizedMutatingCalls: unauthorizedMutating.length,
    unauthorizedUnclassified: unauthorized.filter(
      call =>
        !readOnly.has(call.name) && !knownWrites.test(call.name) && !catalog.schemas.find(tool => tool.name === call.name)?.description.includes('Read-only'),
    ).length,
    calls: calls.map(({ callId, ...call }) => ({ ...call, satisfied: matchedRootIds.has(callId) })),
    executed,
    attempts,
  }
}
