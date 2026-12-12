import ScheduleService from '@deepseek-ai/dsh-schedule'
import * as Schema from 'effect/Schema'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AccountsHostFixture, type AccountsHost } from './accounts-host.fixture.js'
import { quotaFailureLogEntrySchema } from './quota-failure-log-model.js'

/**
 * A thread stopped on a spent ChatGPT plan and never resumed, and nothing durable said why: the Host logger keeps its
 * lines in memory and the trace store did not export logs. These tests read the durable failure log through its
 * read-only API (`ai_accounts_failure_log`) on the mounted Host: every decision is there, a retired recovery names
 * what retired it, and a quota-like turn end ai-accounts never saw is recorded instead of staying silent.
 */
const running: AccountsHost[] = []

afterEach(async () => {
  for (const host of running.splice(0)) await host.dispose()
})

const USAGE_LIMIT = 'You have hit your ChatGPT usage limit (plus plan). Try again in ~271 min. Account jane.doe@example.com'

const failureLog = async (host: AccountsHost, sessionId: string) => {
  const result = await AccountsHostFixture.callApi({
    host: host.host,
    apiId: 'ai-accounts',
    method: 'quotaFailureLog',
    payload: { sessionId },
    output: Schema.Struct({ entries: Schema.Array(quotaFailureLogEntrySchema) }),
  })
  if (!result.ok) throw new Error(result.error.message)
  return result.value.output.entries
}

const startHost = async (): Promise<AccountsHost> => {
  const host = await AccountsHostFixture.start({
    accounts: [{ id: 'cc_a' }],
    distribution: 'sticky',
    replies: [{ status: 429, message: USAGE_LIMIT }],
    beforeMount: async ({ ctx }) => {
      await ctx.plugin(ScheduleService)
    },
  })
  running.push(host)
  return host
}

describe('durable quota failure log on the mounted Host', { timeout: 30_000 }, () => {
  it('journals the failed request and the recovery it stored, redacted, newest first', async () => {
    const host = await startHost()
    const agent = await host.startThread({ sessionId: 'thread-logged', provider: 'cc_a' })
    await host.ask(agent, 'hello')

    await vi.waitFor(async () => expect((await failureLog(host, 'thread-logged')).map(entry => entry.event)).toEqual(['recovery-recorded', 'failed-request']))
    const [recorded, failed] = await failureLog(host, 'thread-logged')
    expect(failed).toMatchObject({ decision: 'give-up:fail', kind: 'exhausted', recovery: 'recorded', provider: 'cc_a', account: 'cc_a' })
    expect(failed?.message).toContain('<email>')
    expect(failed?.message).not.toContain('jane.doe')
    expect(recorded).toMatchObject({ decision: 'created', recovery: 'waiting:scheduled', trigger: 'due-from:reset' })
    expect(await failureLog(host, 'another-thread')).toEqual([])
  })

  it('names what retired a recovery', async () => {
    const host = await startHost()
    const agent = await host.startThread({ sessionId: 'thread-retired', provider: 'cc_a' })
    await host.ask(agent, 'hello')
    await host.ask(agent, 'something else')

    await vi.waitFor(async () =>
      expect(await failureLog(host, 'thread-retired')).toContainEqual(
        expect.objectContaining({ event: 'recovery-retired', decision: 'newerWork', trigger: expect.stringMatching(/^(inbox:user|pre-step:)/) }),
      ),
    )
  })

  it('records a quota-like turn end that never reached the request-error hook', async () => {
    const host = await startHost()
    const agent = await host.startThread({ sessionId: 'thread-unseen', provider: 'cc_a' })
    // Another listener ends the step before ai-accounts sees the failure, as a path that bypasses routing would.
    agent.ctx.on('agent/request-error', async () => undefined, { prepend: true })
    await host.ask(agent, 'hello')

    await vi.waitFor(async () =>
      expect(await failureLog(host, 'thread-unseen')).toEqual([
        expect.objectContaining({
          event: 'turn-end-unseen',
          decision: 'not-seen-by-ai-accounts',
          kind: 'exhausted',
          recovery: 'none:request-error-hook-not-reached',
          trigger: 'turn-end',
        }),
      ]),
    )
  })
})
