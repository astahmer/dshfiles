/// <reference lib="esnext.disposable" />

import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { access, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import LlmRuntime, { LlmAdapter, createUserMessage, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import { buildForkSeed } from '@deepseek-ai/dsh-session/fork'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import * as Spawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as Executor from '@deepseek-ai/dsh-tool-executor-native'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import WorkingDirectoryService from '@deepseek-ai/dsh-working-directory'
import AgentLoop from '../../agent-loop/src/native/index.ts'
import { expect, test, vi } from 'vitest'

const DATA = `${'Synthetic reference: apples are red; stones are grey.\n'.repeat(64)}CANARY=7`
const TASK = 'Return ACK. The synthetic reference contains CANARY=7.'
const message = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
const sha = (text: string) => createHash('sha256').update(text).digest('hex')

// Never install a provider transport. Nine local scripted completions are not model inference calls.
class Capture extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  override async listModels(provider: string) {
    return [{ provider, id: 'scripted', name: 'Offline capture' }]
  }
  override async resolveModel(provider: string, model: string) {
    return { provider, id: model, name: model }
  }
  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (options.provider !== 'offline-preflight' || this.requests.length >= 9) throw new Error('Unexpected request')
    this.requests.push(options)
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'ACK' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ACK' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

// Capture the actual loop -> adapter boundary, not a fabricated provider HTTP payload.
// Only transport identities are normalized; sources/replay metadata remain visible in the fingerprint.
const normalize = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(normalize)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => [key, ['id', 'sessionId'].includes(key) && typeof item === 'string' ? '<identity>' : normalize(item)]),
  )
}
const boundary = (request: GenerateOptions) => ({ messages: request.messages, tools: request.tools ?? [], system: request.system ?? '' })
const bytes = (text: string) => Buffer.byteLength(text, 'utf8')

const withPreflight = async (
  run: (fixture: { root: string; ctx: Context; track: (handle: { dispose(): Promise<void> }) => void; networkCalls: () => number }) => Promise<void>,
): Promise<void> => {
  await using cleanup = new AsyncDisposableStack()
  const prefix = join(tmpdir(), 'context-preflight-')
  const root = await mkdtemp(prefix)
  if (!root.startsWith(prefix)) throw new Error('Unexpected scratch path')
  cleanup.defer(() => rm(root, { recursive: true, force: true }))

  // Freeze Date only; real scheduling remains enabled. Hash assertions compare repeats within this run.
  vi.useFakeTimers({ toFake: ['Date'] })
  cleanup.defer(() => {
    vi.useRealTimers()
  })
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
  const network = vi.spyOn(globalThis, 'fetch')
  cleanup.defer(() => {
    network.mockRestore()
  })
  network.mockImplementation(async () => {
    throw new Error('Network forbidden in offline preflight')
  })
  const ctx = new Context()
  cleanup.defer(() => ctx.fiber.dispose())
  await run({ root, ctx, track: handle => cleanup.defer(() => handle.dispose()), networkCalls: () => network.mock.calls.length })
}

// Explicit invocation keeps this research fixture out of plugin src/ and ordinary typechecking.
test('offline request-shape preflight: fresh/forked threads and subagents', async () => {
  await withPreflight(async ({ root, ctx, track, networkCalls }) => {
    // Load the pinned DSH dev dependency's own fork backend, without adding another plugin dependency.
    const core = createRequire(realpathSync(new URL('../node_modules/@deepseek-ai/dsh/package.json', import.meta.url)))
    const Fork: typeof Spawn = await import(pathToFileURL(core.resolve('@deepseek-ai/dsh-subagent-fork-in-process')).href)
    const adapter = new Capture()
    for (const plugin of [SessionStore, SessionProjectionRegistry, LlmRuntime, ToolRuntime, SystemPrompt, LocalFileSystem]) await ctx.plugin(plugin)
    await ctx.plugin(WorkingDirectoryService, { defaultDirectory: root })
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(AgentLoop)
    await ctx.plugin(SubagentRuntime)
    await ctx.plugin({ name: 'preflight-spawn', inject: ['subagents'], apply: Spawn.apply }, { providerName: 'spawn' })
    await ctx.plugin({ name: 'preflight-fork', inject: ['subagents'], apply: Fork.apply }, { providerName: 'fork' })
    await ctx.plugin(Executor)
    ctx.llm.registerAdapter(['offline-preflight'], adapter)
    ctx.tools.register(
      defineTool({
        name: 'synthetic_probe',
        description: 'Synthetic schema, never executed.',
        parameters: {},
        output: { schema: { type: 'object', properties: {}, additionalProperties: false }, render: () => [{ type: 'text', text: 'never executed' }] },
        execute: async () => {
          throw new Error('Tools forbidden')
        },
      }),
    )
    const options = { provider: 'offline-preflight', model: 'scripted' }
    const parent = await ctx.agents.create({ sessionId: SessionId('preflight-parent'), agentOptions: options })
    track(parent)
    parent.agent.followup(message(DATA))
    await parent.agent.whenIdle()
    const events = parent.agent.session.snapshotEvents()
    const end = events.findLast(event => event.type === 'turn/end')
    if (end === undefined) throw new Error('Missing completed seed turn')
    const seed = buildForkSeed(events, end.seq)
    const rows: {
      arm: string
      repeat: number
      rawBytes: number
      normalizedBytes: number
      schemaSha256: string
      inputSha256: string
      prefix256Sha256: string
      commonWithSeedBytes: number
      roles: string[]
    }[] = []
    for (const arm of ['fresh-thread', 'fork-thread', 'fresh-subagent', 'fork-subagent']) {
      for (let repeat = 0; repeat < 2; repeat++) {
        const before = adapter.requests.length
        if (arm.endsWith('thread')) {
          const input: Parameters<typeof ctx.agents.create>[0] = {
            sessionId: SessionId(`preflight-${arm}-${repeat}`),
            agentOptions: options,
          }
          const handle = await ctx.agents.create(arm === 'fork-thread' ? { ...input, seed } : input)
          track(handle)
          handle.agent.followup(message(arm === 'fresh-thread' ? `${DATA}\n\n${TASK}` : TASK))
          await handle.agent.whenIdle()
        } else {
          const started = await ctx.subagents.startActivation({
            provider: arm === 'fresh-subagent' ? 'spawn' : 'fork',
            parent: parent.agent,
            prompt: [{ type: 'text', text: arm === 'fresh-subagent' ? `${DATA}\n\n${TASK}` : TASK }],
            label: 'Synthetic preflight',
            delivery: 'caller',
            signal: new AbortController().signal,
          })
          const result = await started.result
          expect(JSON.stringify(result.output)).toContain('ACK')
        }
        expect(adapter.requests).toHaveLength(before + 1)
        const request = adapter.requests[before]
        if (request === undefined) throw new Error('Missing captured request')
        expect(JSON.stringify(request.messages)).toContain('CANARY=7')
        expect(JSON.stringify(request.messages)).toContain(TASK)
        expect(JSON.stringify(request.messages).split(JSON.stringify(DATA).slice(1, -1))).toHaveLength(2)
        const serialized = JSON.stringify(normalize(boundary(request)))
        const seedRequest = adapter.requests[0]
        if (seedRequest === undefined) throw new Error('Missing seed request')
        const seedBytes = Buffer.from(JSON.stringify(normalize(boundary(seedRequest))))
        const inputBytes = Buffer.from(serialized)
        let commonWithSeedBytes = 0
        while (commonWithSeedBytes < Math.min(seedBytes.length, inputBytes.length) && seedBytes[commonWithSeedBytes] === inputBytes[commonWithSeedBytes])
          commonWithSeedBytes++
        rows.push({
          arm,
          repeat,
          rawBytes: bytes(JSON.stringify(boundary(request))),
          normalizedBytes: bytes(serialized),
          schemaSha256: sha(JSON.stringify(normalize(request.tools ?? []))),
          inputSha256: sha(serialized),
          prefix256Sha256: createHash('sha256').update(inputBytes.subarray(0, 256)).digest('hex'),
          commonWithSeedBytes,
          roles: request.messages.map(item => item.role),
        })
      }
    }
    expect(adapter.requests).toHaveLength(9)
    expect(networkCalls()).toBe(0)
    expect(new Set(rows.map(row => row.schemaSha256)).size).toBe(1)
    for (const arm of new Set(rows.map(row => row.arm))) {
      expect(new Set(rows.filter(row => row.arm === arm).map(row => row.inputSha256)).size).toBe(1)
    }
    // Missing usage is deliberately not represented as zero tokens or zero billed cost.
    console.log(
      JSON.stringify(
        {
          boundary: 'owned agent-loop -> local LlmAdapter (not provider HTTP)',
          externalModelCalls: 0,
          fetchCalls: networkCalls(),
          scriptedCompletions: adapter.requests.length,
          reportedUsage: null,
          estimatedCost: null,
          actualBill: null,
          rows,
        },
        null,
        2,
      ),
    )
  })
}, 15_000)

test.each([true, false])('cleans up after a disposer rejects (body rejected: %s)', async bodyRejected => {
  const originalFetch = globalThis.fetch
  const timeout = new Error('Preflight operation timed out')
  const disposeFailure = new Error('Handle disposal failed')
  const disposeEarlierHandle = vi.fn(async () => {})
  const disposeContext = vi.fn()
  let scratch: string | undefined
  try {
    const run = withPreflight(async ({ root, ctx, track }) => {
      scratch = root
      ctx.effect(() => disposeContext, 'preflight cleanup probe')
      track({ dispose: disposeEarlierHandle })
      track({
        dispose: async () => {
          throw disposeFailure
        },
      })
      if (bodyRejected) throw timeout
    })
    if (bodyRejected) {
      await expect(run).rejects.toMatchObject({ name: 'SuppressedError', error: disposeFailure, suppressed: timeout })
    } else {
      await expect(run).rejects.toBe(disposeFailure)
    }
    expect(disposeEarlierHandle).toHaveBeenCalledOnce()
    expect(disposeContext).toHaveBeenCalledOnce()
    expect(vi.isFakeTimers()).toBe(false)
    expect(globalThis.fetch).toBe(originalFetch)
    if (scratch === undefined) throw new Error('Fixture never acquired its scratch directory')
    await expect(access(scratch)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    vi.restoreAllMocks()
    vi.useRealTimers()
    if (scratch !== undefined && scratch.startsWith(join(tmpdir(), 'context-preflight-'))) await rm(scratch, { recursive: true, force: true })
  }
})
