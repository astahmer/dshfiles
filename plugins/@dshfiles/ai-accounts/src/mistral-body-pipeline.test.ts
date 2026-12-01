import { createServer, type Server } from 'node:http'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { readAccountUsage } from './account-usage.js'
import { MistralAccountModel } from './mistral-account.js'
import { aiAccountsQueries } from './accounts-queries.js'
import { ProviderUsageModel } from './usage.js'
import type { AccountsUsage, UsageCard } from './api.js'

const nativeFetch = globalThis.fetch
let server: Server | undefined
let home: string | undefined

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  if (server !== undefined) {
    server.closeAllConnections()
    await new Promise<void>(resolve => server?.close(() => resolve()))
    server = undefined
  }
  if (home !== undefined) {
    await rm(home, { recursive: true, force: true })
    home = undefined
  }
})

it('keeps native response bodies single-owner through shared-home concurrent quota, catalog, failures and retry', async () => {
  home = await mkdtemp(join(tmpdir(), 'mistral-body-pipeline-'))
  await writeFile(join(home, '.env'), 'MISTRAL_API_KEY=synthetic-fixture-only\n')
  vi.stubEnv('VIBE_HOME', home)
  let modelsStatus = 200
  let budgetStatus = 200
  let malformedBudget = false
  let invalidBudget = false
  const receipts: { path: string; reads: number; response: Response }[] = []
  server = createServer((request, response) => {
    const path = request.url ?? ''
    const status = path === '/v1/models' ? modelsStatus : path === '/v1/billing/budget' ? budgetStatus : path.startsWith('/v1/model-catalog') ? 404 : 200
    const body =
      path === '/v1/models'
        ? { data: [] }
        : path === '/v1/billing/subscription'
          ? { plan_name: 'Individual' }
          : invalidBudget
            ? { api_budget: { usage_percentage: 'invalid' } }
            : {
                api_budget: { usage_percentage: 100, payg_enabled: false },
                vibe_budget: { usage_percentage: 45 },
              }
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(path === '/v1/billing/budget' && malformedBudget ? '{invalid-json' : JSON.stringify(body))
  })
  await new Promise<void>(resolve => server?.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Fixture did not bind a TCP port')
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    expect(url.origin).toBe('https://api.mistral.ai')
    const response = await nativeFetch(`http://127.0.0.1:${address.port}${url.pathname}${url.search}`, init)
    const receipt = { path: url.pathname, reads: 0, response }
    receipts.push(receipt)
    const json = response.json.bind(response)
    vi.spyOn(response, 'json').mockImplementation(() => {
      receipt.reads++
      return json()
    })
    return response
  })
  const read = (kind: 'mistral' | 'vibe') =>
    readAccountUsage({
      account: { instanceId: kind, kind, homePath: home ?? '', shadowHomePath: '', apiKeyEnv: '', authSource: 'cli', apiBaseUrl: '' },
      shadowRoot: join(home ?? '', 'shadows'),
    })
  const [mistral, vibe] = await Promise.all([read('mistral'), read('vibe'), MistralAccountModel.fetchCatalog('synthetic-fixture-only')])
  expect(mistral).toMatchObject({ status: 'rate-limited', windows: [{ percentRemaining: 0 }, { percentRemaining: 55 }] })
  expect(vibe).toMatchObject({ status: 'ok', windows: [{ percentRemaining: 55 }] })
  for (const status of [401, 429, 503]) {
    modelsStatus = status
    const results = await Promise.all([read('mistral'), read('vibe')])
    expect(results.map(card => card.status)).toEqual(Array(2).fill(status === 401 ? 'unauthenticated' : status === 429 ? 'rate-limited' : 'error'))
    expect(results.every(card => !card.message?.includes('Body is unusable'))).toBe(true)
  }
  modelsStatus = 200
  expect((await read('vibe')).windows[0]?.percentRemaining).toBe(55)
  const lastGood = ProviderUsageModel.stamped(await read('vibe'), 1_000)
  const sweep = (usage: UsageCard): AccountsUsage => ({
    readAt: usage.readAt ?? 0,
    hostName: 'fixture',
    cards: [{ instanceId: 'vibe', displayName: 'Vibe CLI', kind: 'vibe', enabled: true, usage }],
  })
  budgetStatus = 503
  const unavailable = ProviderUsageModel.stamped(await read('vibe'), 2_000)
  expect(unavailable).toMatchObject({ status: 'error' })
  expect(aiAccountsQueries.keepLastGoodUsage(sweep(lastGood), sweep(unavailable))?.cards[0]?.usage).toMatchObject({
    windows: [{ percentRemaining: 55 }],
    readAt: 1_000,
    readFailure: { status: 'error' },
  })
  budgetStatus = 200
  malformedBudget = true
  expect(await read('vibe')).toMatchObject({ status: 'error' })
  malformedBudget = false
  invalidBudget = true
  expect(await read('vibe')).toMatchObject({ status: 'error' })
  invalidBudget = false
  budgetStatus = 503
  modelsStatus = 401
  expect(await read('vibe')).toMatchObject({ status: 'unauthenticated' })
  modelsStatus = 200
  budgetStatus = 403
  expect(await read('vibe')).toMatchObject({ status: 'unsupported' })
  expect(new Set(receipts.map(receipt => receipt.response)).size).toBe(receipts.length)
  expect(receipts.every(receipt => receipt.reads <= 1)).toBe(true)
})
