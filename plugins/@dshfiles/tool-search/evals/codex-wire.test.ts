import { zstdDecompressSync } from 'node:zlib'
import { LlmError, ReasoningEffortId, createUserMessage, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter, type ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { openaiCodexProvider } from '@earendil-works/pi-ai/providers/openai-codex'
import { Schema } from 'effect'
import { afterEach, expect, test, vi } from 'vitest'
import { catalog, limits, runCase, RequestBudget, type Arm } from './runner.js'
import { scenarios } from './scenarios.js'

const provider = 'openai-codex'
const model = 'gpt-6.2-sol'
const syntheticBearer = `fixture.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'fixture-only' } })).toString('base64url')}.fixture`
const upstream = openaiCodexProvider()
const profile: ResolvedPiAiProviderProfile = {
  provider,
  displayName: 'Offline Codex serializer',
  transport: 'sse',
  streamIdleTimeoutMs: 1_000,
  maxRequestImageBytes: 20_971_520,
  maxRequestImages: 50,
  imageOffloadCountQuantum: 10,
  requestImagePixelBudget: 4_194_304,
  requestImageMaxBytes: 1_048_576,
  retryPolicy: { mode: 'normal', maxRetries: 0, retryableCodes: [], initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 },
  modelErrors: new Map(),
  configuredMaxTokens: new Map(),
  piProvider: upstream,
}

const adapter = new PiAiAdapter({
  profiles: () => new Map([[provider, profile]]),
  resolveApiKey: async () => undefined,
  auth: {
    credentials: {
      read: async () => ({ type: 'oauth', access: syntheticBearer, refresh: 'fixture', expires: Date.now() + 3_600_000, persist: false }),
      list: async () => [{ providerId: provider, type: 'oauth' }],
      modify: async () => {
        throw new LlmError('No authentication in wire tests.', 'MISSING_CREDENTIAL')
      },
      delete: async () => {
        throw new LlmError('No authentication in wire tests.', 'MISSING_CREDENTIAL')
      },
    },
    authContext: { env: async () => undefined, fileExists: async () => false },
  },
})

afterEach(() => vi.unstubAllGlobals())

const wireTools = Schema.Array(Schema.Struct({ type: Schema.Literal('function'), name: Schema.String }))
const wireBody = Schema.Struct({
  model: Schema.String,
  max_output_tokens: Schema.Number,
  store: Schema.Boolean,
  tools: Schema.optional(wireTools),
  input: Schema.Array(Schema.Struct({ type: Schema.optional(Schema.String), tools: Schema.optional(wireTools) })),
})
const parseWireBody = Schema.decodeUnknownSync(Schema.fromJsonString(wireBody))

const fakeCodex = () => {
  const bodies: { bytes: number; recipient: string; body: typeof wireBody.Type; hasSignal: boolean; requestedHigh: boolean }[] = []
  const fetch: typeof globalThis.fetch = async (resource, init) => {
    const raw = init?.body
    if (init?.method !== 'POST' || !(typeof raw === 'string' || raw instanceof Uint8Array)) throw new Error('Unexpected fake Codex request.')
    const json = typeof raw === 'string' ? raw : zstdDecompressSync(raw).toString('utf8')
    bodies.push({
      bytes: Buffer.byteLength(json),
      recipient: String(resource),
      body: parseWireBody(json),
      hasSignal: init.signal instanceof AbortSignal,
      requestedHigh: /"(?:reasoning_)?effort":"high"/u.test(json),
    })
    // No network and no model output; force the first retryable provider error.
    return new Response('{"error":{"message":"fixture throttled"}}', { status: 429 })
  }
  vi.stubGlobal('fetch', fetch)
  return bodies
}

for (const arm of ['eager', 'cache-safe'] satisfies Arm[]) {
  test(`${arm} AgentLoop envelope serializes Sol HIGH, max output and fixture tools only to a mocked Codex boundary`, async () => {
    const bodies = fakeCodex()
    const scenario = scenarios[0]
    if (scenario === undefined) throw new Error('Missing fixture.')
    let diagnostic = ''
    const result = await runCase({
      scenario,
      arm,
      budget: new RequestBudget(),
      stream: async function* (options) {
        for await (const chunk of adapter.stream({ ...options, provider })) {
          if (chunk.type === 'finish' && chunk.reason.kind === 'error') diagnostic = chunk.reason.failure.message
          yield chunk
        }
      },
    })
    expect(bodies, diagnostic).toHaveLength(1)
    expect(bodies[0]?.recipient).toBe('https://chatgpt.com/backend-api/codex/responses')
    expect(bodies[0]?.hasSignal).toBe(true)
    expect(bodies[0]?.bytes).toBeLessThanOrEqual(limits.requestJsonBytes)
    expect(bodies[0]?.body).toMatchObject({ model, max_output_tokens: limits.outputTokens, store: false })
    expect(bodies[0]?.requestedHigh).toBe(true)
    const requestTools = arm === 'eager' ? catalog.schemas.map(x => x.name) : ['apply_patch', 'read', 'tool_search', 'tool_call']
    const body = bodies[0]?.body
    if (body === undefined) throw new Error('Missing wire body')
    const declarations = [...(body.tools ?? []), ...body.input.flatMap(item => (item.type === 'additional_tools' ? (item.tools ?? []) : []))]
    const names = declarations.map(tool => tool.name)
    expect(names.toSorted()).toEqual(requestTools.toSorted())
    expect(result.stopReason).toBe('provider-error')
    expect(result.executed).toEqual([])
  })
}

test('a cancelled call cannot reach the mocked Codex HTTP dispatch', async () => {
  const bodies = fakeCodex()
  const options: GenerateOptions = {
    provider,
    model,
    reasoningEffort: ReasoningEffortId('high'),
    maxTokens: limits.outputTokens,
    messages: [createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'fixture' }] })],
    signal: AbortSignal.abort(),
  }
  await expect(
    (async () => {
      for await (const chunk of adapter.stream(options)) {
        if (chunk.type === 'finish') return chunk.reason.kind
      }
    })(),
  ).resolves.toBe('aborted')
  expect(bodies).toEqual([])
})
