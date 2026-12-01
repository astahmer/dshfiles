import { recordSpans } from '@dshfiles/dshx/tracing'
import { afterEach, expect, it, vi } from 'vitest'
import { MistralAccountModel } from './mistral-account.js'
import { aiAccountsQueries } from './accounts-queries.js'
import type { AccountsUsage, UsageCard } from './api.js'
import { ProviderUsageModel } from './usage.js'
import type { MistralBodyStage } from './mistral-body-decode.js'

const stages: readonly MistralBodyStage[] = ['models', 'subscription', 'budget']
const paths = { models: '/v1/models', subscription: '/v1/billing/subscription', budget: '/v1/billing/budget' } as const
const payloads = {
  models: { data: [] }, subscription: { plan_name: 'Individual' },
  budget: { vibe_budget: { usage_percentage: 45 }, api_budget: { usage_percentage: 100, payg_enabled: false } },
}
afterEach(() => vi.unstubAllGlobals())
const read = (kind: 'mistral' | 'vibe' = 'mistral') => MistralAccountModel.readUsage({ kind, keyEnv: '', authSource: 'cli', readCliKey: async () => 'synthetic-key' })

it.each(['models', 'budget'] as const)('attributes an already-consumed %s body to its stage without raw errors or guessed quota', async stage => {
  using recorder = recordSpans()
  const consumed = Response.json(payloads[stage])
  await consumed.text() // Reproduce the observed condition, not a claimed source of the original consumption.
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const current = stages.find(key => paths[key] === new URL(url).pathname)!
    return current === stage ? consumed : Response.json(payloads[current])
  }))
  const failed = await read()
  expect(failed).toMatchObject({ status: 'error', windows: [], message: expect.stringContaining(`Mistral ${stage} response (already-consumed)`) })
  expect(failed.message).not.toContain('Body is unusable')
  expect(failed.message).toContain('Retry the quota read')
  const spans = recorder.spans.filter(span => span.name === 'ai-accounts mistral body decode')
  const failure = spans.find(span => span.attributes['dshx.ai-accounts.stage'] === stage)!
  expect(failure.status.code).toBe('error')
  expect(failure.attributes['dshx.ai-accounts.body_failure']).toBe('already-consumed')
  expect(JSON.stringify(spans.map(span => ({ name: span.name, attributes: span.attributes, status: span.status })))).not.toContain('synthetic-key')
  expect(JSON.stringify(spans.map(span => ({ name: span.name, attributes: span.attributes, status: span.status })))).not.toContain('usage_percentage')

  const lastGood: UsageCard = { ...ProviderUsageModel.emptyUsage('ok', null), windows: [{ label: 'Vibe & Studio allowance', percentRemaining: 55, resetsAt: null }], readAt: 1_000 }
  const sweep = (usage: UsageCard, readAt: number): AccountsUsage => ({ readAt, hostName: 'fixture', cards: [{ instanceId: 'one', displayName: 'Fixture', kind: 'vibe', enabled: true, usage }] })
  const retained = aiAccountsQueries.keepLastGoodUsage(sweep(lastGood, 1_000), sweep(ProviderUsageModel.stamped(failed, 2_000), 2_000))
  expect(retained?.cards[0]?.usage).toMatchObject({ windows: lastGood.windows, readAt: 1_000, readFailure: { status: 'error', message: failed.message } })
})

it.each(['invalid-json', 'already-consumed', 'invalid-payload', 'http-503'] as const)('keeps fresh valid quota when subscription metadata is %s', async failure => {
  using recorder = recordSpans()
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const stage = stages.find(key => paths[key] === new URL(url).pathname)!
    if (stage !== 'subscription') return Response.json(payloads[stage])
    if (failure === 'http-503') return new Response('unavailable', { status: 503 })
    if (failure === 'invalid-json') return new Response('{invalid-json')
    const response = Response.json(failure === 'invalid-payload' ? { plan_name: null } : payloads.subscription)
    if (failure === 'already-consumed') await response.text()
    return response
  }))
  const fresh = ProviderUsageModel.stamped(await read('vibe'), 2_000)
  expect(fresh).toMatchObject({ status: 'ok', plan: null, windows: [{ percentRemaining: 55 }], readAt: 2_000 })
  const old: UsageCard = { ...fresh, readAt: 1_000, windows: [{ label: 'Vibe & Studio allowance', percentRemaining: 10, resetsAt: null }] }
  const sweep = (usage: UsageCard): AccountsUsage => ({ readAt: usage.readAt!, hostName: 'fixture', cards: [{ instanceId: 'one', displayName: 'Fixture', kind: 'vibe', enabled: true, usage }] })
  expect(aiAccountsQueries.keepLastGoodUsage(sweep(old), sweep(fresh))?.cards[0]?.usage).toMatchObject({ windows: fresh.windows, readAt: 2_000 })
  expect(fresh.readFailure).toBeUndefined()
  expect(await read('mistral')).toMatchObject({ status: 'rate-limited', plan: null, windows: [{ percentRemaining: 0 }, { percentRemaining: 55 }] })
  if (failure !== 'http-503') {
    const span = recorder.spans.find(span => span.name === 'ai-accounts mistral body decode' && span.attributes['dshx.ai-accounts.stage'] === 'subscription')!
    expect(span.attributes['dshx.ai-accounts.body_failure']).toBe(failure)
    expect(span.status.code).toBe('error')
  }
})

it.each([403, 404, 503])('preserves billing HTTP %s classification and never guesses quota', async status => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const stage = stages.find(key => paths[key] === new URL(url).pathname)!
    return stage === 'budget' ? new Response('unavailable', { status }) : Response.json(payloads[stage])
  }))
  const fresh = ProviderUsageModel.stamped(await read('vibe'), 2_000)
  expect(fresh).toMatchObject({ status: status === 503 ? 'error' : 'unsupported', windows: [] })
  if (status === 503) {
    const old: UsageCard = { ...ProviderUsageModel.emptyUsage('ok', null), windows: [{ label: 'Vibe & Studio allowance', percentRemaining: 55, resetsAt: null }], readAt: 1_000 }
    const sweep = (usage: UsageCard): AccountsUsage => ({ readAt: usage.readAt!, hostName: 'fixture', cards: [{ instanceId: 'one', displayName: 'Fixture', kind: 'vibe', enabled: true, usage }] })
    expect(aiAccountsQueries.keepLastGoodUsage(sweep(old), sweep(fresh))?.cards[0]?.usage).toMatchObject({ windows: old.windows, readAt: 1_000, readFailure: { status: 'error' } })
  }
})

it.each(['invalid-json', 'invalid-payload'] as const)('keeps models validation actionable for %s without claiming authentication', async failure => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const stage = stages.find(key => paths[key] === new URL(url).pathname)!
    return stage === 'models' ? new Response(failure === 'invalid-json' ? '{bad-json' : '{"data":"invalid"}') : Response.json(payloads[stage])
  }))
  const onAuthenticated = vi.fn()
  const result = await MistralAccountModel.readUsage({ keyEnv: '', authSource: 'cli', readCliKey: async () => 'synthetic-key', onAuthenticated })
  expect(result).toMatchObject({ status: 'error', windows: [], message: expect.stringContaining(`models response (${failure})`) })
  expect(onAuthenticated).not.toHaveBeenCalled()
})

it('keeps model authentication refusal ahead of metadata and budget failures', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const stage = stages.find(key => paths[key] === new URL(url).pathname)!
    return stage === 'models' ? new Response('rejected', { status: 401 }) : stage === 'budget' ? new Response('unavailable', { status: 503 }) : new Response('{invalid-json')
  }))
  expect(await read('vibe')).toMatchObject({ status: 'unauthenticated', windows: [] })
})

it('reads each fresh response once and keeps API exhaustion separate from Vibe allowance', async () => {
  using recorder = recordSpans()
  const reads: ReturnType<typeof vi.fn>[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const stage = stages.find(key => paths[key] === new URL(url).pathname)!
    const response = Response.json(payloads[stage])
    reads.push(vi.spyOn(response, 'json'))
    return response
  }))
  expect(await read()).toMatchObject({ status: 'rate-limited', windows: [{ label: 'API credit', percentRemaining: 0 }, { label: 'Vibe & Studio allowance', percentRemaining: 55 }] })
  expect(await read('vibe')).toMatchObject({ status: 'ok', windows: [{ label: 'Vibe & Studio allowance', percentRemaining: 55 }] })
  expect(recorder.spans.filter(span => span.name === 'ai-accounts mistral body decode')).toHaveLength(6)
  expect(reads).toHaveLength(6)
  for (const spy of reads) expect(spy).toHaveBeenCalledTimes(1)
})

it.each(['invalid-json', 'invalid-payload'] as const)('distinguishes %s billing from missing permission and does not infer exhaustion', async category => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const stage = stages.find(key => paths[key] === new URL(url).pathname)!
    return stage === 'budget' ? new Response(category === 'invalid-json' ? 'private non-JSON response' : '{"vibe_budget":"private-invalid"}') : Response.json(payloads[stage])
  }))
  const failed = await read()
  expect(failed).toMatchObject({ status: 'error', windows: [], message: expect.stringContaining(`budget response (${category})`) })
  expect(failed.message).not.toContain('private')
})
