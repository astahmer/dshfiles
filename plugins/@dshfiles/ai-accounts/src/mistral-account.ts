import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import * as Schema from 'effect/Schema'
import { AccountsRules, type UsageCard } from './api.js'
import { readKeychainSecret } from './keychain.js'
import { CredentialModel, type CredentialValueResolver } from './credentials.js'
import { AiAccountsSchema } from './effect-schema.js'
import { providerFetch } from './provider-request.js'
import { ProviderUsageModel } from './usage.js'

/**
 * Mistral accounts, supporting both the Vibe CLI login and direct API keys.
 *
 * A Mistral plan bills two included buckets: the API credit (`api_budget`), which every plain API-key HTTP request
 * draws (`/v1/chat/completions`), and the Vibe & Studio allowance (`vibe_budget`), which only the official Vibe CLI
 * draws. Like Claude Code accounts, a Mistral account on its CLI login (`authSource === 'cli'`, no key variable)
 * therefore runs through the Vibe CLI (`vibe-acp` by default) so requests draw the Vibe & Studio allowance, while a
 * named API key or credential reference keeps the Mistral HTTP transport.
 */
export const MISTRAL_KIND = 'mistral'
export const DEFAULT_MISTRAL_KEY_ENV = 'MISTRAL_API_KEY'
export const MISTRAL_API_BASE = 'https://api.mistral.ai'
export const MISTRAL_LOGIN_HINT = 'vibe --setup   # choose Launch browser and sign in with your Mistral plan'

/** Mistral Vibe's keyring services, newest first (`vibe/cli-rust/src/credentials/keyring.rs`). */
const VIBE_KEYCHAIN_SERVICES = ['ai.mistral.vibe', 'vibe'] as const
const CATALOG_TIMEOUT_MS = 10_000

/** `$VIBE_HOME` when it is an absolute path, else `~/.vibe`: the directory Mistral Vibe reads its `.env` from. */
const vibeHome = (env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string => {
  const configured = env['VIBE_HOME']?.trim() ?? ''
  return configured !== '' && isAbsolute(configured) ? configured : join(home, '.vibe')
}

/** The last `MISTRAL_API_KEY` assignment of a dotenv file, with quotes, `export` and comments as python-dotenv reads them. */
const parseVibeEnvKey = (text: string, name: string = DEFAULT_MISTRAL_KEY_ENV): string => {
  let found = ''
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim().replace(/^export\s+/u, '')
    if (line === '' || line.startsWith('#')) continue
    const separator = line.indexOf('=')
    if (separator <= 0 || line.slice(0, separator).trim() !== name) continue
    let value = line.slice(separator + 1).trim()
    const quote = value[0]
    if ((quote === '"' || quote === "'") && value.lastIndexOf(quote) > 0) value = value.slice(1, value.lastIndexOf(quote))
    else value = value.replace(/\s+#.*$/u, '')
    found = value.trim()
  }
  return found
}

const readKeychainPassword = async (service: string, account: string): Promise<string> => (await readKeychainSecret({ service, account })) ?? ''

export interface VibeLoginSources {
  readonly directory?: string
  readonly platform?: NodeJS.Platform
  readonly readText?: (path: string) => Promise<string>
  readonly readKeychain?: (service: string, account: string) => Promise<string>
}

/**
 * Mistral Vibe's stored key, in Vibe's own order after the environment: `$VIBE_HOME/.env`, then the macOS Keychain.
 * Linux and Windows keyrings are not read; those Hosts use `.env` or a key reference.
 */
const readVibeKey = async (sources: VibeLoginSources = {}): Promise<string> => {
  const readText = sources.readText ?? ((path: string) => readFile(path, 'utf8'))
  try {
    const fromFile = parseVibeEnvKey(await readText(join(sources.directory ?? vibeHome(), '.env')))
    if (fromFile !== '') return fromFile
  } catch {
    // No .env: Vibe may have used the keyring.
  }
  if ((sources.platform ?? process.platform) !== 'darwin') return ''
  const readKeychain = sources.readKeychain ?? readKeychainPassword
  for (const service of VIBE_KEYCHAIN_SERVICES) {
    const key = (await readKeychain(service, DEFAULT_MISTRAL_KEY_ENV)).trim()
    if (key !== '') return key
  }
  return ''
}

/**
 * The key an account serves with. A named reference wins; `cli` reads only Mistral Vibe's login; `reference` never
 * falls back to it, so a missing named key cannot silently borrow another identity.
 */
const readMistralKey = async (
  keyEnv: string,
  resolveCredential?: CredentialValueResolver,
  authSource?: 'cli' | 'reference',
  readCliKey: () => Promise<string> = () => readVibeKey(),
): Promise<string> => {
  const name = keyEnv.trim() === '' ? DEFAULT_MISTRAL_KEY_ENV : keyEnv.trim()
  const named = authSource === 'cli' ? '' : resolveCredential === undefined ? CredentialModel.readKeyFromEnv(name) : await resolveCredential(name)
  if (named.trim().length > 0) return named.trim()
  if (authSource === 'reference') return ''
  return (await readCliKey()).trim()
}

const capabilitiesSchema = Schema.Struct({
  completion_chat: Schema.optional(Schema.Boolean),
  function_calling: Schema.optional(Schema.Boolean),
  vision: Schema.optional(Schema.Boolean),
})

const catalogModelSchema = Schema.Struct({
  id: AiAccountsSchema.trimmedName(160),
  capabilities: Schema.optional(capabilitiesSchema),
  max_context_length: Schema.optional(Schema.NullOr(Schema.Number.check(Schema.isFinite()))),
  deprecation: Schema.optional(Schema.NullOr(Schema.String)),
})

/** `GET /v1/model-catalog?surface=vibe-code`: the models a Vibe plan offers (`vibe/core/model_catalog/models.py`). */
const vibeCatalogSchema = Schema.Struct({ models: AiAccountsSchema.list(catalogModelSchema, 500) })
/** `GET /v1/models`: the documented model list. */
const modelListSchema = Schema.Struct({ data: AiAccountsSchema.list(catalogModelSchema, 500) })

export interface MistralCatalogEntry {
  readonly id: string
  readonly contextWindow?: number
  /** Absent when the catalog does not say, so a template keeps its own input. */
  readonly vision?: boolean
}

const catalogEntries = (models: readonly (typeof catalogModelSchema.Type)[]): readonly MistralCatalogEntry[] => {
  const seen = new Set<string>()
  const entries: MistralCatalogEntry[] = []
  for (const model of models) {
    // DSH drives tools, so a model that cannot call them is not offered; embeddings, OCR and moderation drop out here.
    if (seen.has(model.id) || model.capabilities?.completion_chat !== true || model.capabilities.function_calling !== true) continue
    if (model.deprecation !== undefined && model.deprecation !== null) continue
    seen.add(model.id)
    const context = model.max_context_length
    entries.push({
      id: model.id,
      ...(context !== undefined && context !== null && context > 0 && { contextWindow: context }),
      ...(model.capabilities.vision !== undefined && { vision: model.capabilities.vision }),
    })
  }
  return entries
}

const parseMistralCatalog = (payload: unknown): readonly MistralCatalogEntry[] => {
  const vibe = AiAccountsSchema.decodeResult(vibeCatalogSchema, payload)
  if (vibe._tag === 'Success') return catalogEntries(vibe.success.models)
  return catalogEntries(AiAccountsSchema.decode(modelListSchema, payload).data)
}

const withTimeout = (signal: AbortSignal | undefined, ms: number): AbortSignal =>
  signal === undefined ? AbortSignal.timeout(ms) : AbortSignal.any([signal, AbortSignal.timeout(ms)])

const getJson = (input: {
  readonly apiKey: string
  readonly path: string
  readonly operation: 'catalog' | 'usage' | 'credits'
  readonly signal: AbortSignal
}): Promise<Response> =>
  providerFetch({
    provider: MISTRAL_KIND,
    operation: input.operation,
    url: `${MISTRAL_API_BASE}${input.path}`,
    init: { headers: { accept: 'application/json', authorization: `Bearer ${input.apiKey}` }, redirect: 'error', signal: input.signal },
  })

/** The models this key may call: the Vibe plan catalog when Mistral serves it, else the documented `/v1/models`. */
const fetchMistralCatalog = async (apiKey: string, signal?: AbortSignal): Promise<readonly MistralCatalogEntry[]> => {
  const key = apiKey.trim()
  if (key === '') throw new Error(`No Mistral key. Run \`vibe --setup\` or store ${DEFAULT_MISTRAL_KEY_ENV} for this account.`)
  const requestSignal = withTimeout(signal, CATALOG_TIMEOUT_MS)
  try {
    const vibe = await getJson({ apiKey: key, path: '/v1/model-catalog?surface=vibe-code', operation: 'catalog', signal: requestSignal })
    if (vibe.ok) {
      const entries = parseMistralCatalog(await vibe.json())
      if (entries.length > 0) return entries
    }
  } catch (cause) {
    if (requestSignal.aborted) throw cause
    // Undocumented catalog unavailable or unparsable: fall back to the documented list.
  }
  const response = await getJson({ apiKey: key, path: '/v1/models', operation: 'catalog', signal: requestSignal })
  if (!response.ok) throw new Error(`Mistral model catalog request failed (${String(response.status)}).`)
  return parseMistralCatalog(await response.json())
}

const subscriptionSchema = Schema.Struct({ plan_name: Schema.String, vibe_payg_enabled: Schema.optional(Schema.NullOr(Schema.Boolean)) })
export type MistralSubscription = typeof subscriptionSchema.Type
/** One included monthly bucket: the Vibe & Studio allowance or the API credit, each with its own percentage. */
const budgetDetailSchema = Schema.Struct({
  usage_percentage: Schema.Number.check(Schema.isFinite()),
  initial_budget: Schema.optional(Schema.NullOr(Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0)))),
  currency: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(8)))),
  reset_at: Schema.optional(Schema.NullOr(Schema.String)),
  payg_enabled: Schema.optional(Schema.NullOr(Schema.Boolean)),
})
type MistralBudgetDetail = typeof budgetDetailSchema.Type
/**
 * `GET /v1/billing/budget` carries both included buckets in one response: `vibe_budget` for the Vibe & Studio
 * allowance, `api_budget` for the API credit that every plain API-key request draws (2026-11-27 capture). Vibe's own
 * reader predates `api_budget` and reads only `vibe_budget` (`vibe/app_server/_billing.py`), which is why a card built
 * on its model can say "100% left" while the API credit is nearly spent.
 */
const budgetSchema = Schema.Struct({
  vibe_budget: Schema.optional(Schema.NullOr(budgetDetailSchema)),
  api_budget: Schema.optional(Schema.NullOr(budgetDetailSchema)),
})
export type MistralBudget = typeof budgetSchema.Type

const MISTRAL_NO_BUDGET_MESSAGE =
  'Mistral reported no allowance or API credit for this key (an API-only key, or a member without usage permission). Check usage in console.mistral.ai.'

const WINDOW_LABELS = { api: 'API credit', vibe: 'Vibe & Studio allowance' } as const

/** The window a bucket becomes: percent left, its reset, and the credit it is spending when Mistral reports amounts. */
const budgetWindow = (label: string, detail: MistralBudgetDetail): UsageCard['windows'][number] => {
  const resetsAt = detail.reset_at === undefined || detail.reset_at === null ? Number.NaN : Date.parse(detail.reset_at)
  const limit = detail.initial_budget === undefined || detail.initial_budget === null ? null : detail.initial_budget
  const currency = detail.currency === undefined || detail.currency === null || detail.currency.trim() === '' ? null : detail.currency.trim()
  const amount =
    limit === null || currency === null ? {} : { amount: { used: Math.round(((limit * detail.usage_percentage) / 100) * 100) / 100, limit, currency } }
  return {
    label,
    percentRemaining: ProviderUsageModel.remainingFromUsed(detail.usage_percentage),
    resetsAt: Number.isFinite(resetsAt) ? resetsAt : null,
    ...amount,
  }
}

/** The tightest bucket decides the card's status: the API credit can be spent while the Vibe allowance is untouched. */
const tightestBudget = (budgets: readonly { readonly label: string; readonly detail: MistralBudgetDetail }[]) =>
  [...budgets].sort((left, right) => right.detail.usage_percentage - left.detail.usage_percentage)[0]

/** Turn Vibe's billing reads into a card; `null` reads are the 403/404 Vibe also treats as "no data". */
const mistralUsageCard = (subscription: MistralSubscription | null, budget: MistralBudget | null, kind: 'mistral' | 'vibe' = 'mistral'): UsageCard => {
  const planName = subscription === null ? null : subscription.plan_name.trim().slice(0, 64) || null
  const vibe = budget?.vibe_budget ?? null
  const api = kind === 'vibe' ? null : (budget?.api_budget ?? null)
  if (vibe === null && api === null) {
    const message =
      kind === 'vibe' ? 'Mistral reported no Vibe & Studio allowance for this login. Check usage in console.mistral.ai.' : MISTRAL_NO_BUDGET_MESSAGE
    return { ...ProviderUsageModel.emptyUsage('unsupported', message), plan: planName }
  }
  const budgets = [
    ...(api === null ? [] : [{ label: WINDOW_LABELS.api, detail: api }]),
    ...(vibe === null ? [] : [{ label: WINDOW_LABELS.vibe, detail: vibe }]),
  ]
  const tightest = tightestBudget(budgets)
  const spent = tightest !== undefined && tightest.detail.usage_percentage >= 100
  return {
    status: spent && tightest?.detail.payg_enabled !== true ? 'rate-limited' : 'ok',
    message:
      spent && tightest !== undefined
        ? tightest.detail.payg_enabled === true
          ? `Pay-as-you-go continues after the ${tightest.label} is spent.`
          : `The ${tightest.label} is spent and pay-as-you-go is off: requests fail until it resets.`
        : null,
    identity: null,
    plan: planName,
    windows: budgets.map(entry => budgetWindow(entry.label, entry.detail)),
    bankedResets: 0,
    bankedResetExpiries: [],
  }
}

/**
 * Plan quota from the billing reads Mistral Vibe's footer uses (`vibe/app_server/_billing.py`). They are not in
 * Mistral's public API reference, so this is best effort: authentication is proven by the documented `/v1/models`,
 * and a missing allowance reads `unsupported` rather than a guessed percentage.
 */
const readMistralUsage = async (input: {
  readonly kind?: 'mistral' | 'vibe'
  readonly keyEnv: string
  readonly authSource?: 'cli' | 'reference' | undefined
  readonly resolveCredential?: CredentialValueResolver | undefined
  readonly onAuthenticated?: (() => void) | undefined
  readonly signal?: AbortSignal | undefined
  readonly readCliKey?: (() => Promise<string>) | undefined
}): Promise<UsageCard> => {
  if (input.signal?.aborted) return ProviderUsageModel.emptyUsage('error', 'Usage collection was cancelled.')
  const key = await readMistralKey(input.keyEnv, input.resolveCredential, input.authSource, input.readCliKey)
  if (key === '') return ProviderUsageModel.emptyUsage('unauthenticated', `Run \`vibe --setup\` or store ${DEFAULT_MISTRAL_KEY_ENV} for this account.`)
  const signal = ProviderUsageModel.usageSignal(input.signal)
  // Subscription metadata is best effort. A failed quota read is not evidence that the account has no allowance.
  const readSubscription = async (): Promise<MistralSubscription | null> => {
    try {
      const response = await getJson({ apiKey: key, path: '/v1/billing/subscription', operation: 'credits', signal })
      if (!response.ok) return null
      const parsed = AiAccountsSchema.decodeResult(subscriptionSchema, await response.json())
      return parsed._tag === 'Success' ? parsed.success : null
    } catch {
      return null
    }
  }
  const readBudget = async (): Promise<{ readonly budget: MistralBudget | null } | { readonly unavailable: string }> => {
    try {
      const response = await getJson({ apiKey: key, path: '/v1/billing/budget', operation: 'credits', signal })
      if (response.status === 403 || response.status === 404) return { budget: null }
      if (!response.ok) return { unavailable: `Mistral returned ${String(response.status)} for billing usage; refresh later.` }
      const parsed = AiAccountsSchema.decodeResult(budgetSchema, await response.json())
      return parsed._tag === 'Success'
        ? { budget: parsed.success }
        : { unavailable: 'Mistral returned an invalid billing usage response; refresh later or check the provider status.' }
    } catch {
      return { unavailable: 'Mistral billing usage could not be read; refresh later or check the provider status.' }
    }
  }
  try {
    const [models, subscription, budget] = await Promise.all([
      getJson({ apiKey: key, path: '/v1/models', operation: 'usage', signal }),
      readSubscription(),
      readBudget(),
    ])
    if (models.status === 401 || models.status === 403)
      return ProviderUsageModel.emptyUsage('unauthenticated', 'Mistral rejected this key; run `vibe --setup` again or replace the key.')
    if (models.status === 429) return ProviderUsageModel.emptyUsage('rate-limited', 'Mistral is rate limiting this key; wait a minute and refresh.')
    if (!models.ok) return ProviderUsageModel.emptyUsage('error', `Mistral returned ${String(models.status)} for the model list; refresh later.`)
    if (AiAccountsSchema.decodeResult(modelListSchema, await models.json())._tag === 'Success' && input.signal?.aborted !== true) input.onAuthenticated?.()
    if ('unavailable' in budget) return ProviderUsageModel.emptyUsage('error', budget.unavailable)
    return mistralUsageCard(subscription, budget.budget, input.kind)
  } catch (cause) {
    return ProviderUsageModel.emptyUsage('error', cause instanceof Error ? cause.message : 'Mistral could not be reached; refresh later.')
  }
}

/** Mistral accounts: Vibe CLI transport on CLI login, HTTP transport on named API keys, catalog and plan quota. */
export class MistralAccountModel {
  static readonly noBudgetMessage = MISTRAL_NO_BUDGET_MESSAGE
  /**
   * A Mistral account on its Mistral Vibe login (`authSource === 'cli'`, no key variable) runs through the official
   * Vibe CLI (`vibe-acp` by default), so requests draw the plan's Vibe & Studio allowance instead of the API credit.
   * A named API key or credential reference keeps the Mistral HTTP API (`api.mistral.ai/v1/chat/completions`).
   */
  static readonly usesCliTransport = AccountsRules.mistralUsesCliTransport
  /** Default bridge for a Mistral account using the Vibe CLI login: ACP bridges DSH's tools out of the box. */
  static readonly bridge = AccountsRules.mistralBridge
  static readonly vibeHome = vibeHome
  static readonly parseVibeEnvKey = parseVibeEnvKey
  static readonly readVibeKey = readVibeKey
  static readonly readKey = readMistralKey
  static readonly parseCatalog = parseMistralCatalog
  static readonly fetchCatalog = fetchMistralCatalog
  static readonly usageCard = mistralUsageCard
  static readonly readUsage = readMistralUsage
}
