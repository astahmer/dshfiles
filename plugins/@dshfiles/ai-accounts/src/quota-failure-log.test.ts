import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import { afterEach, describe, expect, it } from 'vitest'
import { createQuotaFailureLog, QuotaFailureLogLimits } from './quota-failure-log.js'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const openLog = async (root: string, now: () => number) => {
  const context = new Context()
  await context.plugin(Storage)
  await context.plugin(StorageJson, { root })
  await context.plugin(StorageDomain, { backend: 'json' })
  const log = createQuotaFailureLog(context, { now })
  const close = async () => {
    await log.close()
    await context.fiber.dispose()
  }
  return { log, close }
}

const tempRoot = async () => {
  const root = await mkdtemp(join(tmpdir(), 'ai-accounts-failure-log-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  return root
}

describe('quota failure log', () => {
  it('survives a restart, newest first, filtered by thread', async () => {
    const root = await tempRoot()
    let clock = 1_000
    const first = await openLog(root, () => clock)
    await first.log.append({ sessionId: 'a', event: 'failed-request', decision: 'give-up:fail', kind: 'exhausted', recovery: 'recorded' })
    clock += 1
    await first.log.append({ sessionId: 'b', event: 'turn-end-unseen', decision: 'not-seen-by-ai-accounts' })
    clock += 1
    await first.log.append({ sessionId: 'a', event: 'recovery-retired', decision: 'newerWork', trigger: 'inbox:user' })
    expect(first.log.lastFailedRequestAt('a')).toBe(1_000)
    await first.close()

    const second = await openLog(root, () => clock)
    cleanups.push(second.close)
    expect((await second.log.list({ sessionId: 'a' })).map(entry => entry.event)).toEqual(['recovery-retired', 'failed-request'])
    expect((await second.log.list()).map(entry => entry.sessionId)).toEqual(['a', 'b', 'a'])
    expect(await second.log.list({ limit: 1 })).toHaveLength(1)
  })

  it('keeps only the newest entries and drops expired ones', async () => {
    const root = await tempRoot()
    let clock = 0
    const { log, close } = await openLog(root, () => clock)
    cleanups.push(close)
    await log.append({ sessionId: 'old', event: 'failed-request', decision: 'unclassified' })
    clock = QuotaFailureLogLimits.retentionMs + 10
    for (let index = 0; index < QuotaFailureLogLimits.maxEntries + 5; index++) {
      clock += 1
      await log.append({ sessionId: `t-${String(index)}`, event: 'failed-request', decision: 'unclassified' })
    }
    const kept = await log.list({ limit: QuotaFailureLogLimits.maxEntries })
    expect(kept).toHaveLength(QuotaFailureLogLimits.maxEntries)
    expect(kept.some(entry => entry.sessionId === 'old' || entry.sessionId === 't-0')).toBe(false)
    expect(kept[0]?.sessionId).toBe(`t-${String(QuotaFailureLogLimits.maxEntries + 4)}`)
  })

  it('redacts identities and credentials and clips long text', async () => {
    const { log, close } = await openLog(await tempRoot(), () => 5)
    cleanups.push(close)
    await log.append({
      sessionId: 's',
      event: 'failed-request',
      decision: 'give-up:fail',
      account: 'jane@example.com',
      message: `Bearer abcdefghijklmnop sk-${'x'.repeat(30)} ${'word '.repeat(100)}`,
    })
    const [entry] = await log.list()
    expect(entry?.account).toBe('<email>')
    expect(entry?.message).not.toContain('abcdefghijklmnop')
    expect(entry?.message).not.toContain('xxxxxxxx')
    expect(entry?.message?.length).toBeLessThanOrEqual(240)
  })
})
