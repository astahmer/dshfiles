import * as Schema from 'effect/Schema'
import { afterEach, describe, expect, it } from 'vitest'
import { AccountsHostFixture, type AccountsHost } from './accounts-host.fixture.js'
import { quotaContinuationSummarySchema } from './quota-continuation-model.js'

/**
 * A thread that stopped on Claude's plan window ("You've hit your 5-hour limit · resets …") got no quota recovery and
 * had to be restarted by hand: the classifier did not recognise the wording, and nothing recorded why. These tests
 * drive the real agent loop through the mounted Host: the spent plan now leaves a recovery, and every failed request
 * leaves one redacted log line saying how it was classified and whether a recovery was recorded.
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

/** Every line the Host's Cordis logger kept, formatted. */
const logLines = (host: AccountsHost): readonly string[] => {
  const logger: unknown = host.host.ctx.logger
  // SAFETY: Cordis's logger service keeps its recent records in `buffer` ({ args }); absent, the read is an empty list.
  const buffer = (logger as { readonly buffer?: readonly { readonly args: readonly unknown[] }[] }).buffer ?? []
  return buffer.map(record => record.args.map(String).join(' '))
}

const startSingleAccount = async (message: string): Promise<AccountsHost> => {
  const host = await AccountsHostFixture.start({ accounts: [{ id: 'cc_a' }], distribution: 'sticky', replies: [{ status: 400, message }] })
  running.push(host)
  return host
}

describe('quota failure diagnostics on the mounted Host', { timeout: 30_000 }, () => {
  it("records a recovery when Claude's 5-hour plan window stops a thread, and logs why", async () => {
    const host = await startSingleAccount("You've hit your 5-hour limit · resets 9:50pm (Europe/Paris)")
    const agent = await host.startThread({ sessionId: 'thread-quota', provider: 'cc_a' })
    await host.ask(agent, 'hello')

    const recovered = await continuations(host)
    expect(recovered.map(item => [item.sessionId, item.state, item.autoRetry])).toEqual([['thread-quota', 'waiting', true]])
    expect(recovered[0]?.resetAt).toEqual(expect.any(Number))

    const lines = logLines(host)
    expect(lines).toContainEqual(expect.stringMatching(/failed request session=thread-quota provider=cc_a account=cc_a .*kind=exhausted decision=give-up recovery=recorded/))
    expect(lines).toContainEqual(expect.stringMatching(/quota recovery created session=thread-quota continuation=\S+ state=waiting autoRetry=true due=\S+ dueFrom=reset/))
  })

  it('logs an unclassified failure with its redacted wording and records no recovery', async () => {
    const host = await startSingleAccount('Plan quota gone for jane.doe@example.com, come back later')
    const agent = await host.startThread({ sessionId: 'thread-unknown', provider: 'cc_a' })
    await host.ask(agent, 'hello')

    expect(await continuations(host)).toEqual([])
    const line = logLines(host).find(text => text.includes('failed request session=thread-unknown'))
    expect(line).toMatch(/kind=unclassified decision=unclassified recovery=none:unclassified-failure/)
    expect(line).toContain('<email>')
    expect(line).not.toContain('jane.doe')
  })
})
