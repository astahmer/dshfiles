import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type AgentHandle } from '@deepseek-ai/dsh-agent'
import { LlmAdapter, LlmRuntime, ToolCallId, createUserMessage, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionStore } from '@deepseek-ai/dsh-session'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { ToolRuntime, defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'
import type { Schema } from 'effect'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import * as AgentLoop from '../../agent-loop/src/host.js'
import toolSearch from '../src/host.js'
import { serializedSchemaBytes } from '../src/schema-measurement.js'
import {
  FixtureCatalog,
  composeTool,
  corpus,
  foreignTool,
  noteMarker,
  offerTool,
  priceTool,
  prompt,
  recall,
  type Arm,
  type Step,
  type Task,
} from './composition-corpus.js'

const route = { provider: 'offline-composition-fixture', model: 'scripted' }
const search = (name: string): Step => ({ call: 'tool_search', args: { query: name, limit: 1 } })
const invoke = (name: string, args: Schema.JsonObject): Step => ({ call: 'tool_call', args: { name, args } })
const message = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })

function lastResult(input: GenerateOptions) {
  const result = input.messages.at(-1)
  if (result?.role !== 'tool') throw new Error('Expected a new tool result at the adapter boundary')
  return { text: FixtureCatalog.texts(result.content), isError: result.isError === true }
}

function discoveryStep(task: Task, index: number, input: GenerateOptions): Step {
  const target = FixtureCatalog.offerFor(task)
  if (index === 0) return search(target)
  const result = lastResult(input)
  if (index === 1) {
    if (result.isError) throw new Error('Discovery itself failed')
    if (task.id === 'foreign-scope') {
      expect(result.text).not.toContain(`## ${foreignTool}`)
      expect(result.text).not.toContain('Foreign offer schema canary')
    } else {
      expect(result.text).toContain(`## ${target}`)
      expect(result.text).toContain('"name"')
    }
    // Negative scope case deliberately probes the exact name even though discovery didn't return it.
    return invoke(target, FixtureCatalog.offerArgs)
  }
  if (result.isError) return { text: FixtureCatalog.refusalFrom(result.text) }
  if (index === 2) return search(priceTool)
  if (index === 3) {
    expect(result.text).toContain(`## ${priceTool}`)
    expect(result.text).toContain('"sku"')
    const lookup = input.messages.at(-3)
    if (lookup?.role !== 'tool') throw new Error('Offer result was not retained across discovery')
    return invoke(priceTool, { sku: FixtureCatalog.skuFrom(FixtureCatalog.texts(lookup.content)) })
  }
  return { text: FixtureCatalog.quoteFrom(result.text) }
}

class OfflineAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  attempts = 0

  constructor(
    private readonly task: Task,
    private readonly arm: Arm,
  ) {
    super()
  }

  override async *stream(input: GenerateOptions): AsyncIterable<StreamChunk> {
    const index = this.attempts++
    if (input.provider !== route.provider || input.model !== route.model || index >= 6) throw new Error('Unexpected offline adapter request')
    this.requests.push(input)
    const step = this.nextStep(index, input)
    if ('text' in step) {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: step.text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: step.text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    const id = ToolCallId(`fixture-${index}`)
    const args = JSON.stringify(step.args)
    yield { type: 'block-start', index: 0, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index: 0, id, name: step.call, argumentsDelta: args }
    yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: step.call, arguments: args } }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  }

  private nextStep(index: number, input: GenerateOptions): Step {
    if (input.messages.some(item => item.role === 'user' && FixtureCatalog.texts(item.content) === recall)) {
      const answer = input.messages.findLast(item => item.role === 'assistant' && FixtureCatalog.texts(item.content) !== '')
      return { text: FixtureCatalog.quoteFrom(FixtureCatalog.texts(answer?.content ?? [])) }
    }
    if (this.arm === 'discovery') return discoveryStep(this.task, index, input)
    if (index === 0) return { call: composeTool, args: {} }
    const result = lastResult(input)
    return { text: result.isError ? FixtureCatalog.refusalFrom(result.text) : FixtureCatalog.quoteFrom(result.text) }
  }
}

// This compiled fixture accepts no program or tool name from the model. It can dispatch only the two fixture calls below.
function registerComposition(ctx: Context, task: Task) {
  const pipeline = new ToolExecutionPipeline(ctx)
  const run = async (exec: ToolRunContext, name: string, args: Schema.JsonObject): Promise<string> => {
    exec.signal.throwIfAborted()
    const { agent, toolSet } = exec
    if (agent === undefined || toolSet === undefined || exec.parent !== undefined) throw new Error('Expected a live native step')
    const prepared = await pipeline.prepare({
      name,
      arguments: args,
      agent,
      toolSet,
      signal: exec.signal,
      parent: exec.token,
      callId: ToolCallId(`${exec.callId}:${name}`),
      rootCallId: exec.rootCallId,
    })
    const settled = await pipeline.complete(prepared.exec, prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared)
    for (const context of settled.additionalContexts ?? []) exec.deferContext(context)
    if (settled.isError) throw new Error(settled.error.message)
    if (settled.concludesTurn === true) throw new Error('Unexpected terminal fixture tool')
    return FixtureCatalog.texts(settled.content)
  }
  ctx.tools.register(
    defineTool({
      name: composeTool,
      description: 'Look up a synthetic orchid offer and return its price; stop if the offer cannot be read.',
      parameters: {},
      output: { schema: { type: 'string' }, render: (_args, quote) => [{ type: 'text', text: quote }] },
      execute: async (_args, exec) => {
        const sku = FixtureCatalog.skuFrom(await run(exec, FixtureCatalog.offerFor(task), FixtureCatalog.offerArgs))
        return FixtureCatalog.quoteFrom(await run(exec, priceTool, { sku }))
      },
    }),
  )
}

// Resolve the exact native timeout policy bundled with the pinned DSH dev dependency (no extra dependency).
const requireFromCore = createRequire(realpathSync(new URL('../node_modules/@deepseek-ai/dsh/package.json', import.meta.url)))
const timeoutPolicy: { name: string; inject: string[]; apply(ctx: Context): void } = await import(
  pathToFileURL(requireFromCore.resolve('@deepseek-ai/dsh-tool-call-timeout-policy')).href
)

function untilAborted(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
}

const toolDescription = { schema: { type: 'string' as const }, render: (_args: Schema.JsonObject, text: string) => [{ type: 'text' as const, text }] }

async function run(task: Task, arm: Arm) {
  const ctx = new Context()
  const handles: AgentHandle[] = []
  const bodies: string[] = []
  const policyChecks: string[] = []
  const abortObserved: string[] = []
  const nestedErrors: Array<{ name: string; code: string | undefined }> = []
  try {
    for (const plugin of [
      SessionProjectionRegistry,
      SessionStore,
      SystemPrompt,
      LlmRuntime,
      AgentRegistry,
      ToolRuntime,
      NativeToolExecutor,
      AgentLoop,
      timeoutPolicy,
    ]) {
      await ctx.plugin(plugin)
    }
    ctx.on('tools/pre-execute', (exec, next) => {
      if (exec.parent !== undefined) policyChecks.push(exec.name)
      if (task.id === 'policy-deny' && exec.name === offerTool) return Promise.resolve({ kind: 'deny', reason: 'fixture policy denied offer lookup' })
      return next()
    })
    ctx.on('tools/result', (exec, result) => {
      if (exec.parent !== undefined && result.isError) nestedErrors.push({ name: exec.name, code: result.error.info?.code })
      return undefined
    })
    ctx.tools.register(
      defineTool({
        name: offerTool,
        description: 'Read a synthetic catalog offer and its SKU by name.',
        parameters: { name: { type: 'string', required: true } },
        output: toolDescription,
        ...(task.id === 'tool-timeout' && { timeoutMs: 10 }),
        execute: async (args, exec) => {
          bodies.push(`${offerTool}:${args.name}`)
          if (task.id === 'target-error') throw new Error('offer lookup failed')
          if (task.id === 'turn-cancel' || task.id === 'tool-timeout') {
            if (task.id === 'turn-cancel') {
              if (exec.agent === undefined) throw new Error('No agent to cancel')
              exec.agent.cancel({ kind: 'user' })
            }
            // The real deadline/turn signal should win; the watchdog only prevents stuck test cleanup on regressions.
            await untilAborted(AbortSignal.any([exec.signal, AbortSignal.timeout(1000)]))
            if (!exec.signal.aborted) throw new Error('Fixture watchdog: tool did not receive cancellation')
            abortObserved.push(task.id)
            exec.signal.throwIfAborted()
          }
          return FixtureCatalog.offerText(args.name)
        },
      }),
    )
    ctx.tools.register(
      defineTool({
        name: priceTool,
        description: 'Read a synthetic price by SKU.',
        parameters: { sku: { type: 'string', required: true } },
        output: toolDescription,
        execute: async args => {
          bodies.push(`${priceTool}:${args.sku}`)
          return FixtureCatalog.priceText(args.sku)
        },
      }),
    )
    if (arm === 'composed') registerComposition(ctx, task)
    if (toolSearch.setup === undefined) throw new Error('Tool-search Host setup is missing')
    await ctx.plugin({ ...toolSearch, apply: toolSearch.setup }, { alwaysVisible: arm === 'composed' ? [composeTool] : [] })

    const adapter = new OfflineAdapter(task, arm)
    ctx.llm.registerAdapter([route.provider], adapter)
    if (task.id === 'foreign-scope') {
      const other = await ctx.agents.create({ sessionId: SessionId('foreign-owner-never-prompted'), agentOptions: route })
      handles.push(other)
      other.agent.ctx.tools.register(
        defineTool({
          name: foreignTool,
          description: 'Foreign offer schema canary',
          parameters: { name: { type: 'string', required: true } },
          output: toolDescription,
          execute: async args => {
            bodies.push(`${foreignTool}:${args.name}`)
            return FixtureCatalog.offerText(args.name)
          },
        }),
      )
      expect(ctx.tools.get(foreignTool, other.agent)?.name).toBe(foreignTool)
    }
    const { agent, dispose } = await ctx.agents.create({ sessionId: SessionId('composition-fixture'), agentOptions: route })
    handles.push({ agent, dispose })
    if (task.id === 'foreign-scope') expect(ctx.tools.get(foreignTool, agent)).toBeUndefined()

    const started = performance.now()
    agent.followup(message(prompt))
    await agent.whenIdle()
    if (task.id === 'dependent-result') {
      agent.followup(message(recall))
      await agent.whenIdle()
    }
    const fixtureMs = performance.now() - started
    const events = agent.session.snapshotEvents()
    const results = events.flatMap(event => (event.type === 'tool/result' ? [event.data.message] : []))
    const answers = events.flatMap(event => (event.type === 'assistant/message' ? [FixtureCatalog.texts(event.data.message.content)].filter(Boolean) : []))
    const rootCalls = events.flatMap(event => (event.type === 'tool/call' ? [event.data.name] : []))
    const turns = events.flatMap(event => (event.type === 'turn/end' ? [event.data.reason] : []))
    return { adapter, bodies, policyChecks, abortObserved, nestedErrors, answers, results, rootCalls, turns, fixtureMs }
  } finally {
    for (const handle of handles.reverse()) await handle.dispose()
    await ctx.fiber.dispose()
  }
}

beforeEach(() => {
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Network forbidden in offline tool composition eval'))
})
afterEach(() => {
  const calls = vi.mocked(fetch).mock.calls.length
  vi.restoreAllMocks()
  expect(calls).toBe(0)
})

test.each(corpus)(
  '$id: same task through discovery and checked-in composition',
  async task => {
    const rows = []
    for (const arm of ['discovery', 'composed'] as const) {
      const result = await run(task, arm)
      const { requests, attempts } = result.adapter
      const isComposed = arm === 'composed'
      const success = task.id === 'dependent-result'
      expect(result.bodies).toEqual(task.bodies)
      expect(result.abortObserved).toEqual(task.terminal === 'aborted' || task.id === 'tool-timeout' ? [task.id] : [])
      const expectedPolicyChecks = task.id === 'foreign-scope' ? (isComposed ? [foreignTool] : []) : success ? [offerTool, priceTool] : [offerTool]
      expect(result.policyChecks).toEqual(expectedPolicyChecks)
      if (task.id === 'tool-timeout') expect(result.nestedErrors).toEqual([{ name: offerTool, code: 'TOOL_TIMEOUT' }])
      expect(result.answers).toEqual(success ? [task.outcome, task.outcome] : task.outcome === null ? [] : [task.outcome])
      expect(result.turns).toEqual(
        success
          ? [{ kind: 'completed' }, { kind: 'completed' }]
          : [task.terminal === 'aborted' ? { kind: 'aborted', reason: { kind: 'user' } } : { kind: 'completed' }],
      )
      expect(result.rootCalls).toEqual(
        isComposed ? [composeTool] : success ? ['tool_search', 'tool_call', 'tool_search', 'tool_call'] : ['tool_search', 'tool_call'],
      )
      expect(attempts).toBe(task.requests[arm])
      expect(requests).toHaveLength(attempts)
      const schemaNames = (request: GenerateOptions) => (request.tools ?? []).map(tool => tool.name).sort()
      const expectedSchemas = isComposed ? [composeTool, 'tool_call', 'tool_search'] : ['tool_call', 'tool_search']
      expect(requests.map(schemaNames)).toEqual(Array.from({ length: attempts }, () => expectedSchemas))
      const loggedToolOutput = JSON.stringify(result.results)
      if (success) {
        const retainedRequest = JSON.stringify(requests.at(-1)?.messages)
        for (const output of [loggedToolOutput, retainedRequest]) {
          expect(output).toContain(task.outcome)
          if (isComposed) expect(output).not.toContain(noteMarker)
          else expect(output).toContain(noteMarker)
        }
      }
      if (task.id === 'foreign-scope') expect(loggedToolOutput).not.toContain('Foreign offer schema canary')
      rows.push({
        arm,
        schemaNames: [...new Set(requests.flatMap(schemaNames))],
        schemaBytesByRequest: requests.map(input => serializedSchemaBytes(JSON.stringify(input.tools ?? []))),
        requestJsonBytesByRequest: requests.map(input =>
          serializedSchemaBytes(JSON.stringify({ tools: input.tools ?? [], messages: input.messages, system: input.system ?? '' })),
        ),
        loggedToolContentJsonBytes: serializedSchemaBytes(JSON.stringify(result.results.flatMap(message => message.content))),
        adapterCalls: attempts,
        rootCalls: result.rootCalls.length,
        nestedPolicyChecks: result.policyChecks.length,
        bodyCalls: result.bodies.length,
        fixtureMs: Number(result.fixtureMs.toFixed(2)),
      })
    }
    console.info(JSON.stringify({ task: task.id, externalModelCalls: 0, reportedUsage: null, estimatedCost: null, actualBill: null, rows }))
  },
  10_000,
)
