import ScheduleService from '@deepseek-ai/dsh-schedule'
import type { Agent } from '@deepseek-ai/dsh-agent'
import * as Schema from 'effect/Schema'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AccountsHostFixture, type AccountsHost } from './accounts-host.fixture.js'
import { quotaContinuationSummarySchema } from './quota-continuation-model.js'
import { quotaFailureLogEntrySchema } from './quota-failure-log-model.js'

/**
 * A thread stopped on "You have hit your ChatGPT usage limit (plus plan). Try again in ~271 min." with automatic retry
 * on, and never resumed. ai-accounts had stored the recovery and created its "Quota recovery" schedule, but DSH's
 * Schedule service tells every live Session a task involves about each change by injecting a `[SCHEDULE CHANGE]`
 * notice (source `schedule`) into its inbox. ai-accounts took that notice for newer user work, invalidated the
 * recovery and deleted the schedule it had just created (Session log: schedule `created` at seq 1329, `deleted` at
 * seq 1332). These tests mount the real Schedule service next to the real agent loop so the notice really arrives.
 */
const running: AccountsHost[] = []

afterEach(async () => {
  for (const host of running.splice(0)) await host.dispose()
})

const continuationsSchema = Schema.Struct({
  scheduleAvailable: Schema.Boolean,
  continuations: Schema.Array(quotaContinuationSummarySchema),
})

const continuations = async (host: AccountsHost) => {
  const result = await AccountsHostFixture.callApi({ host: host.host, apiId: 'ai-accounts', method: 'quotaContinuations', payload: undefined, output: continuationsSchema })
  if (!result.ok) throw new Error(result.error.message)
  return result.value.output.continuations
}

const setAutoRetry = async (host: AccountsHost, input: { readonly continuationId: string; readonly sessionId: string; readonly enabled: boolean }) => {
  const result = await AccountsHostFixture.callApi({
    host: host.host,
    apiId: 'ai-accounts',
    method: 'setQuotaContinuationAutoRetry',
    payload: input,
    output: Schema.Struct({ updated: Schema.Boolean }),
  })
  if (!result.ok) throw new Error(result.error.message)
  return result.value.output.updated
}

const retirements = async (host: AccountsHost, sessionId: string) => {
  const result = await AccountsHostFixture.callApi({
    host: host.host,
    apiId: 'ai-accounts',
    method: 'quotaFailureLog',
    payload: { sessionId },
    output: Schema.Struct({ entries: Schema.Array(quotaFailureLogEntrySchema) }),
  })
  if (!result.ok) throw new Error(result.error.message)
  return result.value.output.entries.filter(entry => entry.event === 'recovery-retired').map(entry => entry.trigger)
}

const scheduleChangeNotices = (agent: Agent): readonly string[] =>
  AccountsHostFixture.eventsOfType(agent, 'agent/inbox/spliced')
    .flatMap(event => JSON.stringify(event.data).match(/\[SCHEDULE CHANGE\][^"]*?change: (\w+)/g) ?? [])
    .map(match => match.replace(/^[\s\S]*change: /, ''))

const USAGE_LIMIT = 'You have hit your ChatGPT usage limit (plus plan). Try again in ~271 min.'

describe('quota recovery next to the native Schedule service', { timeout: 30_000 }, () => {
  it('keeps the recovery and its schedule when DSH announces the schedule it just created', async () => {
    const host = await AccountsHostFixture.start({
      accounts: [{ id: 'cc_a' }],
      distribution: 'sticky',
      replies: [{ status: 429, message: USAGE_LIMIT }],
      beforeMount: async ({ ctx }) => {
        await ctx.plugin(ScheduleService)
      },
    })
    running.push(host)
    const agent = await host.startThread({ sessionId: 'thread-usage-limit', provider: 'cc_a' })
    await host.ask(agent, 'hello')

    // DSH announces the schedule ai-accounts created; once the notice is in the inbox, ai-accounts has seen it.
    await vi.waitFor(() => expect(scheduleChangeNotices(agent)).toContain('created'))
    const [stored] = await continuations(host)
    if (stored === undefined) throw new Error('The usage limit left no quota recovery.')
    // Recovery writes run one at a time per thread, so this call settles only after the notice was handled.
    expect(await setAutoRetry(host, { continuationId: stored.continuationId, sessionId: 'thread-usage-limit', enabled: true })).toBe(true)

    expect(await continuations(host)).toMatchObject([{ sessionId: 'thread-usage-limit', state: 'waiting', autoRetry: true, scheduled: true }])
    const listed = await host.host.ctx.get('schedule')?.list({ active: true })
    expect(listed?.items.map(task => task.title)).toEqual(['Quota recovery'])
    // Before the fix the durable log read `trigger=inbox:schedule:[SCHEDULE CHANGE]` here.
    expect(await retirements(host, 'thread-usage-limit')).toEqual([])
  })

  it('still lets real newer work overtake the recovery', async () => {
    const host = await AccountsHostFixture.start({
      accounts: [{ id: 'cc_a' }],
      distribution: 'sticky',
      replies: [{ status: 429, message: USAGE_LIMIT }],
      beforeMount: async ({ ctx }) => {
        await ctx.plugin(ScheduleService)
      },
    })
    running.push(host)
    const agent = await host.startThread({ sessionId: 'thread-newer-work', provider: 'cc_a' })
    await host.ask(agent, 'hello')
    await vi.waitFor(() => expect(scheduleChangeNotices(agent)).toContain('created'))

    await host.ask(agent, 'something else')
    await vi.waitFor(async () => expect(await continuations(host)).toEqual([]))
  })
})
