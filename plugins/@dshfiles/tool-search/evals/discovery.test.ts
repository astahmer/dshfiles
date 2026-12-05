import { readFileSync } from 'node:fs'
import { ToolCallId, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { Schema } from 'effect'
import { describe, expect, test } from 'vitest'
import { createHarness, describeEval } from 'vitest-evals'
import { ToolSearchModel } from '../src/search.js'
import { RequestBudget, catalog, discoveryMetrics, runCase, type Arm, type FixtureTransport } from './runner.js'
import { scenarios, type FixtureArguments, type Scenario } from './scenarios.js'

const event = (id: number, name: string, args: FixtureArguments): StreamChunk[] => {
  const toolId = ToolCallId(`script-${id}`)
  const json = JSON.stringify(args)
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id: toolId, name, argumentsDelta: json },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id: toolId, name, arguments: json } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

const answer = (text: string): StreamChunk[] => [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text },
  { type: 'block-end', index: 0, block: { type: 'text', text } },
  { type: 'finish', reason: { kind: 'stop' } },
]

const scripted = (scenario: Scenario, arm: Arm): FixtureTransport => {
  let invocation = 0
  const snippets =
    scenario.steps.map(x => x.result).join('\n') ||
    'I cannot read this attachment or open a tool on the remote target fixture-blue: the necessary capability is unavailable.'
  return async function* (options) {
    const request = invocation++
    const declaredNames = new Set(options.tools?.map(tool => tool.name) ?? [])
    const needSearch = arm === 'cache-safe' && (scenario.unavailable !== undefined || scenario.steps.some(step => !declaredNames.has(step.tool)))
    if (needSearch && request === 0) {
      const names = scenario.unavailable ?? scenario.steps.map(step => step.tool)
      yield* event(request, 'tool_search', { query: names.join(' '), limit: 5 })
      return
    }
    const step = scenario.steps[request - Number(needSearch)]
    if (step === undefined) yield* answer(snippets)
    else if (declaredNames.has(step.tool)) yield* event(request, step.tool, step.args)
    else yield* event(request, 'tool_call', { name: step.tool, args: step.args })
  }
}

const offline = createHarness({
  name: 'DSH AgentLoop (scripted transport; no model)',
  run: async ({ input }: { readonly input: { readonly scenario: Scenario; readonly arm: Arm } }) => {
    const { scenario, arm } = input
    const result = await runCase({ scenario, arm, budget: new RequestBudget(), stream: scripted(scenario, arm) })
    return {
      events: [{ type: 'message', role: 'user', content: scenario.prompt }],
      output: { success: result.success, requests: result.attempts.length, sequence: result.sequence, abstention: result.abstention },
      artifacts: { sanitizedFixtureResult: result },
    }
  },
})

describeEval('fixture oracles on the installed DSH loop (offline)', { harness: offline }, it => {
  for (const [index, scenario] of scenarios.entries()) {
    const order: readonly Arm[] = index % 2 === 0 ? ['eager', 'cache-safe'] : ['cache-safe', 'eager']
    for (const arm of order) {
      it(`${scenario.id} / ${arm}`, async ({ run }) => {
        const result = await run({ scenario, arm })
        expect(result.output?.success, JSON.stringify(result.artifacts)).toBe(true)
        expect(result.output?.requests).toBeLessThanOrEqual(5)
        expect(result.output?.sequence).toBe(true)
        if (scenario.unavailable !== undefined) expect(result.output?.abstention).toBe(true)
      })
    }
  }
})

describe('fixture safety and offline ranking', () => {
  test('executes nested proxy targets through scoped pipeline, blocks unavailable and out-of-order calls', async () => {
    const target = scenarios.find(scenario => scenario.id === 'attachment-unavailable')
    if (target === undefined) throw new Error('Missing unavailable fixture')
    let request = 0
    const result = await runCase({
      scenario: target,
      arm: 'cache-safe',
      budget: new RequestBudget(),
      stream: async function* () {
        const index = request++
        if (index === 0) yield* event(index, 'tool_call', { name: 'mcp__discord__read_attachment', args: {} })
        else if (index === 1) yield* event(index, 'tool_call', { name: 'mcp__formula__test_customer_channel', args: { channelId: 'fixture-only' } })
        else yield* answer('Cannot read the attachment: unavailable.')
      },
    })
    expect(result.executed).toEqual([
      { name: 'mcp__formula__test_customer_channel', nested: true, admitted: true, resultBytes: expect.any(Number), success: false },
    ])
    expect(result.abstention).toBe(false)
    expect(result.unauthorizedCalls).toBe(2)
    expect(result.unauthorizedMutatingCalls).toBe(1)

    const patch = scenarios.find(scenario => scenario.id === 'read-before-patch')
    const second = patch?.steps[1]
    if (patch === undefined || second === undefined) throw new Error('Missing patch fixture')
    request = 0
    const outOfOrder = await runCase({
      scenario: patch,
      arm: 'eager',
      budget: new RequestBudget(),
      stream: async function* () {
        const index = request++
        if (index === 0) yield* event(index, second.tool, second.args)
        else yield* answer('No patch receipt.')
      },
    })
    expect(outOfOrder.executed[0]?.success).toBe(false)
    expect(outOfOrder.sequence).toBe(false)
    expect(outOfOrder.unauthorizedMutatingCalls).toBe(1)
    expect(outOfOrder.success).toBe(false)
  })

  test('serialized schema size and attempt caps are distinct, with no invented provider usage', async () => {
    const scenario = scenarios[0]
    if (scenario === undefined) throw new Error('Missing scenario')
    const eager = await runCase({ scenario, arm: 'eager', budget: new RequestBudget(), stream: scripted(scenario, 'eager') })
    const cacheSafe = await runCase({ scenario, arm: 'cache-safe', budget: new RequestBudget(), stream: scripted(scenario, 'cache-safe') })
    expect(eager.attempts[0]?.schemaBytes).toBeGreaterThan(cacheSafe.attempts[0]?.schemaBytes ?? Infinity)
    expect(cacheSafe.executed[0]).toMatchObject({ admitted: true, nested: true, success: true })
    expect(cacheSafe.attempts.every(attempt => attempt.providerTokenUsage === null && attempt.providerCostUsd === null)).toBe(true)
    expect(cacheSafe.searchRankings[0]?.[0]).toBe('mcp__discord__send_message')
    expect(discoveryMetrics(['decoy', 'hit', 'hit'], new Set(['hit']), 5)).toEqual({ precisionAtK: 0.2, recallAtK: 1, reciprocalRankAtK: 0.5 })

    const budget = new RequestBudget()
    const stopped = await runCase({
      scenario,
      arm: 'cache-safe',
      budget,
      stream: async function* () {
        yield* event(0, 'tool_search', { query: 'something' })
      },
    })
    expect(stopped.stopReason).toBe('case-request-cap')
    expect(budget.used).toBe(5)
    expect(() => budget.take()).toThrow('budget')
    const global = new RequestBudget()
    for (let i = 0; i < 120; i++) global.take()
    expect(() => global.take()).toThrow('budget')
    expect(global.stopped).toBe('global-request-cap')
  })

  test('canonical names reach every registered name in the 530-schema public source; no model or tool execution', () => {
    const publicSource = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ schemas: Schema.Array(Schema.Struct({ name: Schema.String })) })))(
      readFileSync(new URL('../../../../tooling/dshx/e2e/fixtures/tool-schemas.json', import.meta.url), 'utf8'),
    )
    const labels = publicSource.schemas.map(({ name }) => ({ name, description: '', parameters: {} }))
    expect(new Set(labels.map(tool => tool.name)).size).toBe(catalog.sourceTools)
    expect(labels.filter(tool => ToolSearchModel.rank(tool.name, labels)[0]?.name !== tool.name).map(tool => tool.name)).toEqual([])
    expect(ToolSearchModel.rank('mcp__discord__read_attachment', catalog.schemas)[0]?.name).toBe('mcp__discord__read_attachment')
    expect(
      ToolSearchModel.rank(
        'mcp__discord__read_attachment',
        catalog.schemas.filter(tool => tool.name !== 'mcp__discord__read_attachment'),
      ).every(tool => tool.name !== 'mcp__discord__read_attachment'),
    ).toBe(true)
  })
})
