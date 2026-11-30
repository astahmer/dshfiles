import { describe, expect, it } from 'vitest'
import { AccountDraftModel } from './account-draft.js'
import { accountProfileSchema, accountsUsageSchema } from './api.js'
import { AccountConnection } from './account-connection-status.js'
import * as Schema from 'effect/Schema'

const account = Schema.decodeUnknownSync(accountProfileSchema)({
  ...AccountDraftModel.newAccountDraft({ kind: 'codex', existing: [] }),
  instanceId: 'codex_work',
  displayName: 'Work',
  signedIn: true,
  identity: null,
  plan: null,
  mode: 'direct',
  state: 'healthy',
  loginHint: '',
  detail: null,
})
const quota = (instanceId: string, status: 'ok' | 'unauthenticated') =>
  Schema.decodeUnknownSync(accountsUsageSchema)({
    readAt: 1234,
    hostName: 'synthetic-host',
    cards: [
      {
        instanceId,
        displayName: 'Work',
        kind: 'codex',
        enabled: true,
        usage: {
          status,
          identity: 'synthetic-account',
          message: status === 'ok' ? 'Authenticated quota response' : 'Rejected credentials',
          windows: [],
          plan: null,
          bankedResets: 0,
          bankedResetExpiries: [],
        },
      },
    ],
  })

describe('reference dashboard observed authentication state', () => {
  it('never turns local credential presence into a token-validity or Connected claim', () => {
    expect(AccountConnection.status(account, null)).toMatchObject({ label: 'Credentials available', authenticated: false, checkedAt: null })
    expect(AccountConnection.status({ ...account, signedIn: false }, null).label).toBe('Not signed in')
  })
  it('uses only the selected account provider response and its observed reading time', () => {
    expect(AccountConnection.status(account, quota('codex_work', 'ok'))).toMatchObject({ label: 'Connected', authenticated: true, checkedAt: 1234 })
    expect(AccountConnection.status(account, quota('codex_work_extra', 'ok'))).toMatchObject({
      label: 'Credentials available',
      authenticated: false,
      checkedAt: null,
    })
  })
  it('provider authentication rejection takes precedence over saved credentials', () => {
    expect(AccountConnection.status(account, quota('codex_work', 'unauthenticated'))).toMatchObject({
      label: 'Sign-in expired',
      health: 'down',
      authenticated: false,
      checkedAt: 1234,
    })
  })
  it('keeps an actual route cooldown visible despite an earlier healthy quota response', () => {
    expect(AccountConnection.status({ ...account, state: 'cooling' }, quota('codex_work', 'ok'))).toMatchObject({
      label: 'Rate limited',
      tone: 'warning',
      authenticated: false,
    })
  })
  it('labels actual authentication choices without inventing identities', () => {
    expect(AccountConnection.authenticationLabel(account)).toBe('ChatGPT (OAuth)')
    expect(AccountConnection.authenticationLabel({ ...account, kind: 'claude', apiKeyEnv: 'secret:EXTERNAL' })).toBe('Credential reference')
    expect(AccountConnection.authenticationLabel({ ...account, kind: 'commandcode', authSource: 'cli', apiKeyEnv: 'COMMANDCODE_API_KEY' })).toBe('CLI login')
    expect(AccountConnection.authenticationLabel({ ...account, kind: 'mistral', authSource: 'cli', apiKeyEnv: '' })).toBe('Vibe CLI login')
    expect(AccountConnection.authenticationLabel({ ...account, kind: 'mistral', authSource: 'reference', apiKeyEnv: 'MISTRAL_WORK_API_KEY' })).toBe(
      'Credential reference',
    )
  })
})
