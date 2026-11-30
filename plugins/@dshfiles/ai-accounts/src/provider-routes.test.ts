import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_COMMANDCODE_KEY_ENV } from './commandcode-provider.js'
import type { AiAccountsConfig } from './account-config.js'
import { COMMANDCODE_KIND, ProviderRoutes, type KeyedRoute } from './provider-routes.js'

const route = (apiKeyEnv: string): KeyedRoute => ({
  kind: COMMANDCODE_KIND,
  instanceId: 'commandcode-work',
  displayName: 'Command Code Work',
  apiKeyEnv,
  apiBaseUrl: '',
  enabled: true,
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('explicit credential source route propagation', () => {
  it('preserves CLI/reference source from saved profiles through config and rebuilt routes', async () => {
    const { AccountDraftModel } = await import('./account-draft.js')
    const { configFromAccountsFile } = await import('./account-config.js')
    const cli = { ...AccountDraftModel.newAccountDraft({ kind: 'commandcode', existing: [] }), apiKeyEnv: '', authSource: 'cli' as const }
    const reference = { ...cli, instanceId: 'commandcode-reference', apiKeyEnv: 'EXPLICIT_API_KEY', authSource: 'reference' as const }
    const config = configFromAccountsFile({ distribution: 'priority', cooldownMs: 0, shadowRoot: '/synthetic/shadows', accounts: [cli, reference] })
    expect(config.opencodeAccounts.map(account => account.authSource)).toEqual(['cli', 'reference'])
    const built = ProviderRoutes.buildRoutes(config)
    expect(built.routes.get(cli.instanceId)).toMatchObject({ authSource: 'cli', apiKeyEnv: '' })
    expect(built.routes.get(reference.instanceId)).toMatchObject({ authSource: 'reference', apiKeyEnv: 'EXPLICIT_API_KEY' })
  })
})

describe('Mistral subscription routes', () => {
  it('builds a Mistral route with VIBE_HOME and ACP bridge default while keeping MISTRAL_API_KEY for keyed mode', async () => {
    const { AccountDraftModel } = await import('./account-draft.js')
    const { configFromAccountsFile } = await import('./account-config.js')
    const vibe = { ...AccountDraftModel.newAccountDraft({ kind: 'mistral', existing: [] }), apiKeyEnv: '', authSource: 'cli' as const }
    const custom = {
      ...vibe,
      instanceId: 'mistral_custom',
      homePath: '/synthetic/vibe-mistral',
      bridge: 'headless' as const,
    }
    const keyed = {
      ...vibe,
      instanceId: 'mistral_key',
      apiKeyEnv: 'MISTRAL_WORK_API_KEY',
      authSource: 'reference' as const,
    }
    const config = configFromAccountsFile({ distribution: 'priority', cooldownMs: 0, shadowRoot: '/synthetic/shadows', accounts: [vibe, custom, keyed] })
    const built = ProviderRoutes.buildRoutes(config)
    const mistral = built.routes.get(vibe.instanceId)
    expect(mistral).toMatchObject({ kind: 'mistral', authSource: 'cli', apiKeyEnv: '', home: join(homedir(), '.vibe'), bridge: 'acp' })
    expect(mistral?.kind === 'mistral' && ProviderRoutes.keyEnvFor(mistral)).toBe('MISTRAL_API_KEY')
    expect(built.routes.get('mistral_custom')).toMatchObject({
      kind: 'mistral',
      authSource: 'cli',
      apiKeyEnv: '',
      home: '/synthetic/vibe-mistral',
      bridge: 'headless',
    })
    expect(built.routes.get('mistral_key')).toMatchObject({
      kind: 'mistral',
      authSource: 'reference',
      apiKeyEnv: 'MISTRAL_WORK_API_KEY',
    })
  })
})

describe('Vibe CLI routes', () => {
  it('builds a route whose home is the VIBE_HOME the CLI signed in to', async () => {
    const { AccountDraftModel } = await import('./account-draft.js')
    const { configFromAccountsFile } = await import('./account-config.js')
    const generated = AccountDraftModel.newAccountDraft({ kind: 'vibe', existing: [] })
    const custom = { ...generated, instanceId: 'vibe_alt', homePath: '/synthetic/vibe-alt' }
    const config = configFromAccountsFile({ distribution: 'priority', cooldownMs: 0, shadowRoot: '/synthetic/shadows', accounts: [generated, custom] })
    expect(config.vibeAccounts.map(account => account.home)).toEqual(['~/.vibe', '/synthetic/vibe-alt'])
    const built = ProviderRoutes.buildRoutes(config)
    expect(built.rejected).toEqual([])
    expect(built.routes.get(generated.instanceId)).toMatchObject({ kind: 'vibe', home: join(homedir(), '.vibe') })
    expect(built.routes.get('vibe_alt')).toMatchObject({ kind: 'vibe', home: '/synthetic/vibe-alt' })
  })

  it('carries the per-account bridge, defaulting an account that never chose one to the headless CLI', async () => {
    const { AccountDraftModel } = await import('./account-draft.js')
    const { configFromAccountsFile } = await import('./account-config.js')
    const generated = AccountDraftModel.newAccountDraft({ kind: 'vibe', existing: [] })
    const acp = { ...generated, instanceId: 'vibe_acp', bridge: 'acp' as const }
    const config = configFromAccountsFile({ distribution: 'priority', cooldownMs: 0, shadowRoot: '/synthetic/shadows', accounts: [generated, acp] })
    expect(config.vibeAccounts.map(account => account.bridge)).toEqual(['headless', 'acp'])
    const built = ProviderRoutes.buildRoutes(config)
    expect(built.routes.get(generated.instanceId)).toMatchObject({ kind: 'vibe', bridge: 'headless' })
    expect(built.routes.get('vibe_acp')).toMatchObject({ kind: 'vibe', bridge: 'acp' })
  })
})

describe('managed setup Codex routes', () => {
  it('builds the enabled route directly in the private scratch home created by the Host', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-managed-route-'))
    vi.stubEnv('DSH_HOME', home)
    vi.resetModules()
    const { AccountHomePolicy } = await import('./account-home-policy.js')
    const { openAccountStore } = await import('./fixtures/account-store.js')
    const accountStoreService = await openAccountStore(AccountHomePolicy.filePath())
    const { configFromAccountsFile } = await import('./account-config.js')
    const { ProviderRoutes } = await import('./provider-routes.js')
    const { CodexHomeModel } = await import('./codex-home.js')
    const created = await accountStoreService.createSetupAccount({ kind: 'codex', requestId: '11111111-1111-4111-8111-111111111111' })
    const expectedHome = join(home, 'plugins', 'ai-accounts', 'homes', created.instanceId)
    expect(created.file.accounts).toEqual([])
    const draft = created.draft
    expect(draft.enabled).toBe(false)
    const enabled = await accountStoreService.upsertAccount({ ...draft, enabled: true })
    const config = configFromAccountsFile(enabled)
    const account = config.codexAccounts[0]
    if (account === undefined) throw new Error('Expected setup Codex config')
    const built = ProviderRoutes.buildRoutes(config)
    expect(built.rejected).toEqual([])
    expect([...built.routes.keys()]).toEqual([created.instanceId])
    expect(built.routes.get(created.instanceId)).toMatchObject({
      kind: 'codex',
      enabled: true,
      layout: { mode: 'direct', sharedHomePath: expectedHome, effectiveHomePath: expectedHome },
    })
    expect(built.routes.get(created.instanceId)).toMatchObject({ layout: AccountHomePolicy.codexLayoutFor(account, config.codexShadowRoot) })
    // The exception belongs to the managed policy, not a relaxation of the raw/global Codex guard.
    expect(() => CodexHomeModel.resolveLayout({ homePath: expectedHome, shadowHomePath: expectedHome })).toThrow()
  })

  it('still rejects a near-match path, a mismatched account id, or a noncanonical configured path', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-managed-route-'))
    vi.stubEnv('DSH_HOME', home)
    vi.resetModules()
    const { AccountHomePolicy } = await import('./account-home-policy.js')
    const { openAccountStore } = await import('./fixtures/account-store.js')
    const accountStoreService = await openAccountStore(AccountHomePolicy.filePath())
    const { configFromAccountsFile } = await import('./account-config.js')
    const { ProviderRoutes } = await import('./provider-routes.js')
    const created = await accountStoreService.createSetupAccount({ kind: 'codex', requestId: '11111111-1111-4111-8111-111111111111' })
    // Layout validation is a pure fixture: preparation itself never publishes a route.
    const config = configFromAccountsFile({ ...created.file, accounts: [created.draft] })
    const account = config.codexAccounts[0]
    if (account === undefined) throw new Error('Expected setup Codex config')
    for (const invalid of [
      { ...account, homePath: `${account.homePath}/near-match`, shadowHomePath: `${account.homePath}/near-match` },
      { ...account, instanceId: 'codex_manual' },
      { ...account, homePath: `${account.homePath}/../${created.instanceId}`, shadowHomePath: `${account.homePath}/../${created.instanceId}` },
    ]) {
      const built = ProviderRoutes.buildRoutes({ ...config, codexAccounts: [invalid] })
      expect(built.routes.size).toBe(0)
      expect(built.rejected).toHaveLength(1)
    }
  })
})

describe('keyed route credentials', () => {
  it('uses Command Code default key when account does not name one', () => {
    expect(ProviderRoutes.keyEnvFor(route(''))).toBe(DEFAULT_COMMANDCODE_KEY_ENV)
  })

  it('trims the key variable named by an account', () => {
    expect(ProviderRoutes.keyEnvFor(route(' CUSTOM_API_KEY '))).toBe('CUSTOM_API_KEY')
  })
})

describe('provider ids another plugin serves', () => {
  const config = (enabled: boolean): AiAccountsConfig => ({
    codexAccounts: [],
    opencodeAccounts: [
      { instanceId: 'commandcode', displayName: '', kind: COMMANDCODE_KIND, apiKeyEnv: '', apiBaseUrl: '', enabled },
      { instanceId: 'opencode-go-work', displayName: '', kind: 'opencode-go', apiKeyEnv: '', apiBaseUrl: '', enabled: true },
    ],
    claudeAccounts: [],
    githubCopilotAccounts: [{ instanceId: 'copilot-work', displayName: 'Copilot Work', enabled }],
    antigravityAccounts: [],
    vibeAccounts: [],
    opencodeApiKey: '',
    distribution: 'sticky',
    cooldownMs: 0,
    codexShadowRoot: '',
  })

  it('leaves out an enabled account whose id is already registered, and says why', () => {
    const { routes, rejected } = ProviderRoutes.buildRoutes(config(true), { takenProviders: new Set(['commandcode']) })
    expect([...routes.keys()]).toEqual(['opencode-go-work', 'copilot-work'])
    expect(routes.get('copilot-work')).toMatchObject({ kind: 'github-copilot', displayName: 'Copilot Work' })
    expect(rejected).toEqual(['commandcode: another plugin already serves provider "commandcode"'])
  })

  it('keeps a disabled account, which registers no adapter', () => {
    const { routes, rejected } = ProviderRoutes.buildRoutes(config(false), { takenProviders: new Set(['commandcode']) })
    expect([...routes.keys()].sort()).toEqual(['commandcode', 'copilot-work', 'opencode-go-work'])
    expect(rejected).toEqual([])
  })
})
