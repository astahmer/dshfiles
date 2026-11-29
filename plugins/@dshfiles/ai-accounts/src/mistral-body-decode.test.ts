import { recordSpans } from '@dshfiles/dshx/tracing'
import { afterEach, expect, it, vi } from 'vitest'
import { MistralAccountModel } from './mistral-account.js'
import { aiAccountsQueries } from './accounts-queries.js'
import type { AccountsUsage, UsageCard } from './api.js'
import { ProviderUsageModel } from './usage.js'
import type { MistralBodyStage } from './mistral-body-decode.js'

const paths = { models: '/v1/models', subscription: '/v1/billing/subscription', budget: '/v1/billing/budget' } as const
const payloads = {
  models: { data: [] }, subscription: { plan_name: 'Individual' },
  budget: { vibe_budget: { usage_percentage: 45 }, api_budget: { usage_percentage: 100, payg_enabled: false } },
}
afterEach(() => vi.unstubAllGlobals())
const read = (kind: 'mistral' | 'vibe' = 'mistral') => MistralAccountModel.readUsage({ kind, keyEnv: '', authSource: 'cli', readCliKey: async () => 'synthetic-key' })

it.each(['models', 'subscription', 'budget'] as const)('attributes an already-consumed %s body to its stage without raw errors or guessed quota', async stage => {
  using recorder = recordSpans()
  const consumed = Response.json(payloads[stage])
  await consumed.text() // Reproduce the observed condition, not a claimed source of the original consumption.
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const current = (Object.keys(paths) as MistralBodyStage[]).find(key => paths[key] === new URL(url).pathname)!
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

it('reads each fresh response once and keeps API exhaustion separate from Vibe allowance', async () => {
  using recorder = recordSpans()
  const reads: ReturnType<typeof vi.fn>[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const stage = (Object.keys(paths) as MistralBodyStage[]).find(key => paths[key] === new URL(url).pathname)!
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
    const stage = (Object.keys(paths) as MistralBodyStage[]).find(key => paths[key] === new URL(url).pathname)!
    return stage === 'budget' ? new Response(category === 'invalid-json' ? 'private non-JSON response' : '{"vibe_budget":"private-invalid"}') : Response.json(payloads[stage])
  }))
  const failed = await read()
  expect(failed).toMatchObject({ status: 'error', windows: [], message: expect.stringContaining(`budget response (${category})`) })
  expect(failed.message).not.toContain('private')
})
