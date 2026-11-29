import { randomUUID } from 'node:crypto'
import { zstdDecompressSync } from 'node:zlib'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import GoalService from '@deepseek-ai/dsh-goal'
import * as GoalRoundDriver from '@deepseek-ai/dsh-goal-round-driver'
import { LlmError, LlmRuntime, ReasoningEffortId, createUserMessage, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import type { ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import * as NativeLlmRetry from '@deepseek-ai/dsh-llm-retry'
import { SessionStore } from '@deepseek-ai/dsh-session'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { ToolRuntime, defineTool } from '@deepseek-ai/dsh-tools'
import { openaiCodexProvider } from '@earendil-works/pi-ai/providers/openai-codex'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as OwnedAgentLoop from '@dshfiles/agent-loop'
import StockAgentLoop from '@deepseek-ai/dsh-agent-loop'
import { CodexPartialAnswers, loadCodexPartialAnswerLoop } from './codex-partial-answer.js'
import { withLunaReserve } from './codex-luna-reserve.js'
import { FastModeService } from './codex-fast-mode.js'
import { EffortPinnedAdapter } from './provider-profile.js'

const PROVIDER = 'codex_partial_answer_fixture'
const TERRA = 'gpt-6.1-terra'
const SOL = 'gpt-6.1-sol'
const USER_TEXT = 'Complete the fixture task.'

beforeEach(() =>
  vi.stubGlobal('fetch', async () => {
    throw new Error('Network is forbidden in the Codex fixture')
  }),
)
afterEach(() => vi.unstubAllGlobals())

interface Reply {
  readonly endTurn?: boolean
  readonly phase?: 'partial_answer' | 'commentary' | 'final_answer'
  readonly tool?: true
  readonly unavailable?: true
}

/** Mirror Codex core's scenarios_partial_answers.rs; stop signal and assistant phase are separate. */
function fixtureResponse(reply: Reply, request: number): Response {
  if (reply.unavailable) return new Response(JSON.stringify({ error: { message: '503 fixture unavailable' } }), { status: 503 })
  const item = reply.tool
    ? { type: 'function_call', id: 'fc_record', call_id: 'call_record', name: 'record', arguments: '{}', status: 'completed' }
    : {
        type: 'message',
        role: 'assistant',
        status: 'completed',
        phase: reply.phase ?? 'final_answer',
        id: `msg_${request}`,
        content: [{ type: 'output_text', text: `fixture answer ${request}`, annotations: [] }],
      }
  const initial = item.type === 'function_call' ? { ...item, arguments: '' } : { ...item, content: [] }
  const frames = [
    { type: 'response.output_item.added', output_index: 0, item: initial },
    { type: 'response.output_item.done', output_index: 0, item },
    {
      type: 'response.completed',
      response: {
        id: `resp_${request}`,
        status: 'completed',
        end_turn: reply.endTurn,
        output: [item],
        usage: { input_tokens: 12, output_tokens: 3, total_tokens: 15 },
      },
    },
  ]
  return new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
}

interface Scenario {
  readonly model?: string
  readonly replies: readonly Reply[]
  readonly goal?: 'active' | 'pause' | 'replace' | 'automatic'
  readonly nativeDriver?: boolean
  readonly lateRevocation?: 'cancel' | 'pause' | 'replace'
  readonly cancel?: boolean
  readonly denySecondAdmission?: boolean
  readonly limit?: number
  readonly stockLoop?: boolean
  readonly reserve?: boolean | 'followup'
  readonly noObserver?: boolean
  readonly normalRetries?: number
  readonly switchModel?: boolean
}

async function run(scenario: Scenario) {
  const ctx = new Context()
  const modelId = scenario.model ?? TERRA
  try {
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolExecutor)
    await ctx.plugin(TokenMeter)
    if (scenario.stockLoop) await ctx.plugin(StockAgentLoop)
    else await OwnedAgentLoop.apply(ctx)
    await ctx.plugin(GoalService)
    if (scenario.nativeDriver) await ctx.plugin(GoalRoundDriver)
    if (scenario.normalRetries !== undefined) await ctx.plugin(NativeLlmRetry)

    let toolRuns = 0
    ctx.tools.register(
      defineTool({
        name: 'record',
        description: 'Record once in the fixture.',
        parameters: {},
        output: { schema: { type: 'string' }, render: () => [{ type: 'text', text: 'recorded' }] },
        execute: async () => {
          toolRuns++
          return 'recorded'
        },
      }),
    )
    const upstream = openaiCodexProvider()
    const upstreamModel = upstream.getModels().find(model => model.id === modelId)
    if (upstreamModel === undefined) throw new Error('Model missing from installed Pi-Ai catalog')
    const wireModel = { ...upstreamModel, provider: PROVIDER, baseUrl: 'https://invalid.example/backend-api' }
    const wireRequests: string[] = []
    const terminalFlags: (boolean | undefined)[] = []
    let beforePayload: (() => void) | undefined
    const loop = await loadCodexPartialAnswerLoop()
    expect(loop).toBeDefined()
    const partialAnswers = new CodexPartialAnswers(scenario.noObserver ? undefined : loop, () => scenario.limit ?? 2)
    const fetchFixture: typeof fetch = async (url, init) => {
      expect(String(url)).toBe('https://invalid.example/backend-api/codex/responses')
      const body = init?.body
      if (typeof body !== 'string' && !ArrayBuffer.isView(body)) throw new Error('Expected JSON or its compressed bytes')
      wireRequests.push(typeof body === 'string' ? body : zstdDecompressSync(Buffer.from(body.buffer, body.byteOffset, body.byteLength)).toString())
      const reply = scenario.replies[wireRequests.length - 1]
      if (reply === undefined) throw new Error('The fixture was asked for an unexpected extra response')
      terminalFlags.push(reply.endTurn)
      return fixtureResponse(reply, wireRequests.length)
    }
    const fixtureProvider: typeof upstream = {
      ...upstream,
      id: PROVIDER,
      getModels: () => [wireModel],
      streamSimple: (model, context, options) => upstream.streamSimple(model, context, options),
    }
    const wrapped = partialAnswers.wrapProvider(fixtureProvider)
    const provider = withLunaReserve({
      upstream: {
        ...wrapped,
        streamSimple: (model, context, options) =>
          wrapped.streamSimple(model, context, {
            ...options,
            fetch: fetchFixture,
            onPayload: async (payload, currentModel) => {
              if (wireRequests.length === 1) {
                const revoke = beforePayload
                beforePayload = undefined
                revoke?.()
              }
              return options?.onPayload?.(payload, currentModel)
            },
          }),
      },
      onReserve: () => scenario.reserve === true || (scenario.reserve === 'followup' && wireRequests.length > 0),
    })
    const profile: ResolvedPiAiProviderProfile = {
      provider: PROVIDER,
      displayName: 'Synthetic Codex',
      transport: 'sse',
      streamIdleTimeoutMs: 1_000,
      maxRequestImageBytes: 1_000,
      requestImagePixelBudget: 1_000,
      requestImageMaxBytes: 1_000,
      maxRequestImages: 1,
      imageOffloadCountQuantum: 1,
      modelErrors: new Map(),
      configuredMaxTokens: new Map(),
      retryPolicy: resolveRetryPolicy(
        { mode: 'normal', maxRetries: scenario.normalRetries ?? 0, retryableCodes: ['SERVER'], backoff: { initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 } },
        'Codex fixture',
      ),
      piProvider: provider,
    }
    // No external auth or I/O: only this in-memory synthetic credential, rejected if refreshed.
    const access = `fixture.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'synthetic' } })).toString('base64url')}.fixture`
    const profiles = new Map([[PROVIDER, profile]])
    ctx.llm.registerAdapter(
      [PROVIDER],
      new EffortPinnedAdapter(
        {
          profiles: () => profiles,
          resolveApiKey: async () => undefined,
          auth: {
            credentials: {
              read: async () => ({ type: 'oauth', access, refresh: 'synthetic-unusable', expires: Date.now() + 3_600_000, persist: false }),
              list: async () => [],
              modify: async () => {
                throw new Error('Fixture must not refresh credentials')
              },
              delete: async () => {
                throw new Error('Fixture must not mutate credentials')
              },
            },
            authContext: { env: async () => undefined, fileExists: async () => false },
          },
        },
        {
          reasoningDefaults: new Map(),
          fastMode: new FastModeService({ isEnabledByDefault: () => false, isAvailable: () => false, isLiveSession: () => true }),
          codexPartialAnswers: partialAnswers,
        },
      ),
    )
    const handle = await ctx.agents.create({
      sessionId: SessionId(randomUUID()),
      agentOptions: {
        provider: PROVIDER,
        model: modelId,
        reasoningEffort: ReasoningEffortId('medium'),
      },
    })
    try {
      const { agent } = handle
      if ((scenario.goal !== undefined && scenario.goal !== 'automatic') || scenario.lateRevocation === 'pause' || scenario.lateRevocation === 'replace') {
        ctx.goals.create(agent, { objective: 'Complete the fixture task.' })
      }
      const originalGoal = ctx.goals.get(agent)
      const admissionSteps: number[] = []
      const offRequest = agent.ctx.on('agent/request', ({ step }, next) => {
        admissionSteps.push(step)
        if (scenario.denySecondAdmission && step === 2) throw new LlmError('Fixture admission refused quota', 'QUOTA')
        return next()
      })
      const settleGoalOrCancel = (target: Agent): void => {
        if (scenario.cancel || scenario.lateRevocation === 'cancel') target.cancel({ kind: 'user' })
        if (originalGoal === undefined) return
        if (scenario.goal === 'pause' || scenario.lateRevocation === 'pause') ctx.goals.pause(target, { id: originalGoal.id, revision: originalGoal.revision })
        if (scenario.goal === 'replace' || scenario.lateRevocation === 'replace') {
          ctx.goals.clear(target, { id: originalGoal.id, revision: originalGoal.revision })
          ctx.goals.create(target, { objective: 'A different fixture task.', maxGoalRounds: 1 })
        }
      }
      if (scenario.lateRevocation !== undefined) {
        // Terra restores phase through another async payload wrapper; Reserve goes straight
        // through this hook. Revoke before each path's first possible fetch.
        beforePayload = () => {
          const revoke = () => settleGoalOrCancel(agent)
          if (scenario.reserve === 'followup') queueMicrotask(revoke)
          else queueMicrotask(() => queueMicrotask(revoke))
        }
      }
      let offGoal: (() => void) | undefined
      const blocked = new Promise<void>(resolve => {
        offGoal = agent.ctx.on('goal/changed', ({ change }) => {
          if (change.operation === 'block') resolve()
        })
      })
      const offEvent = ctx.on('session/event', (session, event) => {
        if (session !== agent.session || event.type !== 'step/end' || event.data.step !== 1) return
        // Goal mutations append to this Session, which is still publishing step/end here.
        if (scenario.goal === 'pause' || scenario.goal === 'replace') queueMicrotask(() => settleGoalOrCancel(agent))
        else if (scenario.cancel) settleGoalOrCancel(agent)
        else if (scenario.switchModel)
          queueMicrotask(() => agent.model.select({ provider: PROVIDER, model: SOL, reasoningEffort: ReasoningEffortId('medium') }))
      })
      try {
        if (scenario.goal === 'automatic') ctx.goals.create(agent, { objective: 'Automatic fixture task.', maxGoalRounds: 1 })
        else await agent.followup(createUserMessage({ content: [{ type: 'text', text: USER_TEXT }], source: { kind: 'user' } }))
        if (scenario.nativeDriver) await blocked
        await agent.whenIdle()
      } finally {
        offGoal?.()
        offEvent()
        offRequest()
      }
      const events = agent.session.snapshotEvents()
      const answerSteps = events.flatMap(event => (event.type === 'assistant/message' ? [event.data.step] : []))
      const endings = events.flatMap(event => (event.type === 'turn/end' ? [event.data.reason] : []))
      return {
        answerSteps,
        endings,
        admissionSteps,
        wireRequests,
        terminalFlags,
        toolRuns,
        goal: ctx.goals.get(agent),
        originalGoal,
        turnsStarted: events.filter(event => event.type === 'turn/start').length,
        retries: events.filter(event => event.type === 'llm/retry').length,
        responseUsage: events.flatMap(event => (event.type === 'assistant/message' ? [event.data.usage?.totalTokens] : [])),
        humanInputs: events.filter(event => event.type === 'user/message' && event.data.source.kind === 'user').length,
        modelVisibleInputs: events.filter(event => event.type === 'user/message' && String(event.data.source.kind) !== 'runtime-context').length,
      }
    } finally {
      await handle.dispose()
    }
  } finally {
    await ctx.fiber.dispose()
  }
}

const PARTIAL: Reply = { endTurn: false, phase: 'partial_answer' }
const FINAL: Reply = { endTurn: true }

describe('Codex Responses partial answers through the owned agent loop', () => {
  it('continues Terra with an exact nonterminal cue, through admission, once in the same turn', async () => {
    const result = await run({ replies: [PARTIAL, FINAL] })
    expect(result.endings).toEqual([{ kind: 'completed' }])
    expect(result.terminalFlags).toEqual([false, true])
    expect(result.answerSteps).toEqual([1, 2])
    expect(result.admissionSteps).toEqual([1, 2])
    expect(result.modelVisibleInputs).toBe(1)
    expect(result.turnsStarted).toBe(1)
    expect(result.responseUsage).toEqual([15, 15])
    expect(result.wireRequests[1]).toContain('"phase":"partial_answer"')
    expect(result.wireRequests[1]?.match(/fixture answer 1/g)).toHaveLength(1)
  })

  it('leaves an active goal and its native round count unchanged while finishing the response', async () => {
    const result = await run({ replies: [PARTIAL, FINAL], goal: 'active' })
    expect(result.terminalFlags).toEqual([false, true])
    expect(result.turnsStarted).toBe(1)
    expect(result.humanInputs).toBe(1)
    expect(result.goal).toMatchObject({ phase: 'active', activation: 'armed', roundsStarted: 0, id: result.originalGoal?.id })
  })

  it.each([
    [SOL, PARTIAL],
    [TERRA, FINAL],
    [TERRA, { phase: 'commentary' }],
  ] as const)('leaves controls unchanged for %s with %j', async (model, reply) => {
    const result = await run({ model, replies: [reply] })
    expect(result.terminalFlags).toEqual(['endTurn' in reply ? reply.endTurn : undefined])
    expect(result.admissionSteps).toEqual([1])
    expect(result.endings).toEqual([{ kind: 'completed' }])
  })

  it.each([{ limit: 0 }, { stockLoop: true }, { reserve: true }, { noObserver: true }])('does not alter unmanaged or disabled paths: %j', async options => {
    const result = await run({ replies: [PARTIAL], ...options })
    expect(result.admissionSteps).toEqual([1])
    expect(result.wireRequests).toHaveLength(1)
    expect(result.endings).toEqual([{ kind: 'completed' }])
  })

  it('does not insert a second request around an ordinary tool result', async () => {
    const result = await run({ replies: [{ endTurn: false, tool: true }, FINAL] })
    expect(result.toolRuns).toBe(1)
    expect(result.admissionSteps).toEqual([1, 2])
    expect(result.wireRequests[1]?.match(/function_call_output/g)).toHaveLength(1)
  })

  it('stops after at most two same-turn samples even if the cue is repeated', async () => {
    const result = await run({ replies: [PARTIAL, PARTIAL, PARTIAL] })
    expect(result.admissionSteps).toEqual([1, 2, 3])
    expect(result.answerSteps).toEqual([1, 2, 3])
    expect(result.endings).toHaveLength(1)
    expect(result.humanInputs).toBe(1)
  })

  it('honors a one-step limit when the provider still requests another sample', async () => {
    const result = await run({ replies: [PARTIAL, PARTIAL], limit: 1 })
    expect(result.admissionSteps).toEqual([1, 2])
    expect(result.wireRequests).toHaveLength(2)
  })

  it('passes a same-turn sample through the normal admission hook and does not dispatch on quota refusal', async () => {
    const result = await run({ replies: [PARTIAL], denySecondAdmission: true })
    expect(result.admissionSteps).toEqual([1, 2])
    expect(result.wireRequests).toHaveLength(1)
    expect(result.endings).toMatchObject([{ kind: 'error', error: { code: 'QUOTA' } }])
  })

  it('keeps normal retries finite on the extra step and counts every dispatched attempt', async () => {
    const result = await run({ replies: [PARTIAL, { unavailable: true }, { unavailable: true }], normalRetries: 1 })
    expect(result.admissionSteps).toEqual([1, 2, 2])
    expect(result.wireRequests).toHaveLength(3)
    expect(result.retries).toBe(1)
    expect(result.endings).toMatchObject([{ kind: 'error', error: { code: 'SERVER' } }])
  })

  it('does not dispatch a stale cue after the user selects another model', async () => {
    const result = await run({ replies: [PARTIAL], switchModel: true })
    expect(result.wireRequests).toHaveLength(1)
    expect(result.endings).toEqual([{ kind: 'completed' }])
  })

  it('does not issue a follow-up after cancellation', async () => {
    const result = await run({ replies: [PARTIAL], cancel: true })
    expect(result.admissionSteps).toEqual([1])
    expect(result.endings).toMatchObject([{ kind: 'aborted' }])
  })

  it.each([
    ['replace', undefined],
    ['pause', undefined],
    ['cancel', undefined],
    ['replace', 'followup'],
    ['pause', 'followup'],
    ['cancel', 'followup'],
  ] as const)('does not dispatch after late %s (Reserve: %s)', async (lateRevocation, reserve) => {
    const result = await run({ replies: [PARTIAL, FINAL], lateRevocation, ...(reserve === undefined ? {} : { reserve }) })
    expect(result.admissionSteps).toEqual([1, 2])
    expect(result.wireRequests).toHaveLength(1)
    expect(result.endings).toMatchObject([{ kind: lateRevocation === 'cancel' ? 'aborted' : 'completed' }])
    if (lateRevocation === 'replace') expect(result.goal?.id).not.toBe(result.originalGoal?.id)
    if (lateRevocation === 'pause') expect(result.goal?.phase).toBe('paused')
  })

  it('continues within the real admitted automatic goal round', async () => {
    const result = await run({ replies: [PARTIAL, FINAL], goal: 'automatic', nativeDriver: true })
    expect(result.terminalFlags).toEqual([false, true])
    expect(result.admissionSteps).toEqual([1, 2])
    expect(result.answerSteps).toEqual([1, 2])
    expect(result.turnsStarted).toBe(1)
    expect(result.humanInputs).toBe(0)
    expect(result.goal).toMatchObject({ phase: 'blocked', roundsStarted: 1, blockedReason: { code: 'round-limit' } })
    expect(result.wireRequests[1]).toContain('"phase":"partial_answer"')
  })

  it('lets the native driver admit a replacement goal on its own new turn, not as the stale follow-up', async () => {
    const result = await run({ replies: [PARTIAL, FINAL], lateRevocation: 'replace', nativeDriver: true })
    expect(result.goal?.id).not.toBe(result.originalGoal?.id)
    expect(result.goal).toMatchObject({ phase: 'blocked', roundsStarted: 1, blockedReason: { code: 'round-limit' } })
    expect(result.admissionSteps).toEqual([1, 2, 1])
    expect(result.answerSteps).toEqual([1, 1])
    expect(result.turnsStarted).toBe(2)
    expect(result.endings).toEqual([{ kind: 'completed' }, { kind: 'completed' }])
    expect(result.wireRequests).toHaveLength(2)
  })

  it.each(['pause', 'replace'] as const)('does not run a stale cue after goal %s', async goal => {
    const result = await run({ replies: [PARTIAL], goal })
    expect(result.admissionSteps).toEqual([1])
    expect(result.wireRequests).toHaveLength(1)
    if (goal === 'pause') expect(result.goal?.phase).toBe('paused')
    else expect(result.goal?.id).not.toBe(result.originalGoal?.id)
  })
})
