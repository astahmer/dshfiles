import { describe, expect, it } from 'vitest'
import { QuotaFailureDiagnostics } from './quota-failure-diagnostics.js'

const claudeWindow = "You've hit your 5-hour limit · resets 9:50pm (Europe/Paris)"

describe('QuotaFailureDiagnostics.redact', () => {
  it('keeps the provider wording that explains a classifier miss', () => {
    expect(QuotaFailureDiagnostics.redact(claudeWindow)).toBe(claudeWindow)
  })

  it('masks e-mail addresses, credentials, URL paths, long ids and opaque tokens', () => {
    const masked = QuotaFailureDiagnostics.redact(
      [
        'account jane.doe@example.com',
        'Authorization: Bearer abc.def-ghi',
        'key sk-proj-ABCDEFGH12345678',
        'see https://api.example.com/v1/orgs/org-123?token=secret',
        'request 0b6e8f8c-1d2a-4c3b-9e8f-7a6b5c4d3e2f',
        'route claude_work_c3616b188acc435bb61f09fcf8a3e5aa',
        `blob ${'Xy9'.repeat(20)}`,
      ].join('\n'),
    )
    expect(masked).not.toMatch(/jane|abc\.def|ABCDEFGH|orgs|secret|0b6e8f8c|188acc|Xy9Xy9/)
    expect(masked).toContain('<email>')
    expect(masked).toContain('<credential>')
    expect(masked).toContain('https://api.example.com/…')
    expect(masked).toContain('<uuid>')
    expect(masked).toContain('claude_work_<id:c3616b>')
    expect(masked).toContain('<token>')
    expect(masked).not.toContain('\n')
  })

  it('bounds the excerpt', () => {
    expect(QuotaFailureDiagnostics.redact('word '.repeat(200)).length).toBeLessThanOrEqual(200)
  })
})

describe('QuotaFailureDiagnostics.describe', () => {
  const base = { sessionId: 'session-1', provider: 'claude_work_c3616b188acc435bb61f09fcf8a3e5aa', accountId: undefined } as const

  it('names an unclassified failure, the case that leaves a spent plan without recovery', () => {
    const { line, attributes } = QuotaFailureDiagnostics.describe({
      ...base,
      failure: { code: 'PI_AI_ERROR', message: 'unexpected wording from jane@example.com' },
      decision: { kind: 'unclassified' },
    })
    expect(line).toMatch(/^ai-accounts: failed request session=session-1 /)
    expect(line).toContain('provider=claude_work_<id:c3616b>')
    expect(line).toContain('kind=unclassified decision=unclassified recovery=none:unclassified-failure')
    expect(line).toContain('message="unexpected wording from <email>"')
    expect(attributes['ai_accounts.failure.recovery']).toBe('none:unclassified-failure')
  })

  it('names each reason a classified failure leaves no recovery', () => {
    const reason = (decision: Parameters<typeof QuotaFailureDiagnostics.describe>[0]['decision']) =>
      QuotaFailureDiagnostics.describe({ ...base, failure: { code: 'QUOTA', message: claudeWindow }, decision }).attributes['ai_accounts.failure.recovery']
    expect(reason({ kind: 'unrouted', failureKind: 'exhausted' })).toBe('none:provider-not-routed-by-ai-accounts')
    expect(reason({ kind: 'give-up', failureKind: 'exhausted', then: 'dsh', rescued: true, recovery: undefined })).toBe('none:dsh-retried-the-step')
    expect(reason({ kind: 'give-up', failureKind: 'transport', then: 'fail', rescued: false, recovery: undefined })).toBe('none:transport-has-no-quota-recovery')
    expect(reason({ kind: 'give-up', failureKind: 'exhausted', then: 'fail', rescued: false, recovery: { autoRetry: true } })).toBe('recorded')
    expect(reason({ kind: 'plan-blocked', autoRetry: false })).toBe('recorded')
  })

  it('says whether the recorded recovery retries by itself', () => {
    const { line } = QuotaFailureDiagnostics.describe({
      ...base,
      accountId: 'claude_work',
      failure: { code: 'PI_AI_ERROR', message: claudeWindow },
      decision: { kind: 'give-up', failureKind: 'exhausted', then: 'fail', rescued: false, recovery: { autoRetry: true } },
    })
    expect(line).toContain('account=claude_work code=PI_AI_ERROR status=0 kind=exhausted decision=give-up recovery=recorded then=fail rescued=false auto_retry=true')
  })
})

describe('QuotaFailureDiagnostics.recordLine', () => {
  it('reports a created recovery with its due time and whether it is scheduled', () => {
    expect(
      QuotaFailureDiagnostics.recordLine('session-1', {
        kind: 'created',
        continuationId: 'c-1',
        state: 'waiting',
        autoRetry: true,
        dueFrom: 'reset',
        dueAt: Date.UTC(2026, 11, 11, 20, 50),
        scheduled: false,
      }),
    ).toBe(
      'ai-accounts: quota recovery created session=session-1 continuation=c-1 state=waiting autoRetry=true due=2026-12-11T20:50:00.000Z dueFrom=reset scheduled=false',
    )
    expect(QuotaFailureDiagnostics.recordLine('session-2', { kind: 'skipped-subagent' })).toBe(
      'ai-accounts: quota recovery skipped session=session-2 reason=subagent-session',
    )
  })
})
