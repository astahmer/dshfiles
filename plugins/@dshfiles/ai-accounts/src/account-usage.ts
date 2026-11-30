import type { AccountProfile, UsageCard } from './api.js'
import { ClaudeAccountModel, claudeAccountService } from './claude-account.js'
import { AccountHomePolicy } from './account-home-policy.js'
import { readCommandCodeUsage } from './commandcode-usage.js'
import type { OAuthCredential } from '@earendil-works/pi-ai'
import { readCopilotUsage } from './copilot-quota.js'
import { CredentialModel, type CredentialValueResolver } from './credentials.js'
import { readCursorUsage } from './cursor-account.js'
import { AntigravityAccountModel, type AntigravityAccountDescription, type AntigravityQuotaReading } from './antigravity-account.js'
import { MistralAccountModel } from './mistral-account.js'
import { VibeAccountModel } from './vibe-account.js'
import { ProviderUsageModel, readCodexUsage, readOpenCodeUsage } from './usage.js'

/** The stored half of a profile this read needs; the observed fields a card shows are never read here. */
type UsageReadAccount = Pick<AccountProfile, 'instanceId' | 'kind' | 'homePath' | 'shadowHomePath' | 'apiKeyEnv' | 'authSource' | 'apiBaseUrl'>

/**
 * One provider read held to its own budget, so a slow provider costs its own card instead of the whole sweep: on time
 * out the read is aborted and the card says so, while every other account keeps its fresh answer.
 */
export const boundedUsageRead = (input: {
  readonly read: (signal: AbortSignal) => Promise<UsageCard>
  readonly timeoutMs: number
  readonly signal?: AbortSignal | undefined
}): Promise<UsageCard> => {
  const budget = AbortSignal.timeout(input.timeoutMs)
  const timedOut = new Promise<UsageCard>(resolve =>
    budget.addEventListener(
      'abort',
      () =>
        resolve(
          ProviderUsageModel.emptyUsage(
            'error',
            `The provider did not answer within ${String(Math.max(1, Math.round(input.timeoutMs / 1000)))} s. Refresh to try again; if it keeps timing out, check the provider's status or this account's sign-in.`,
          ),
        ),
      { once: true },
    ),
  )
  return Promise.race([input.read(input.signal === undefined ? budget : AbortSignal.any([input.signal, budget])), timedOut])
}

/**
 * One account's live quota, read with that account's own credential. The page,
 * the footer and the history recorder all go through here, so a provider is
 * read one way everywhere.
 */
export const readAccountUsage = async (input: {
  readonly account: UsageReadAccount
  /** The file's shadow root: an account with no explicit shadow home reads the one its route uses. */
  readonly shadowRoot: string
  readonly signal?: AbortSignal | undefined
  /** Private per-read evidence; never inferred from a card or replayed from cache. */
  readonly onAuthenticated?: (() => void) | undefined
  readonly resolveCredential?: CredentialValueResolver | undefined
  /** The Copilot account's stored OAuth grant. */
  readonly readCopilotCredential?: ((instanceId: string) => Promise<OAuthCredential | undefined>) | undefined
  /** Reads an Antigravity login through the Host's `agy`. */
  readonly describeAntigravity?: ((home: string) => Promise<AntigravityAccountDescription>) | undefined
  /** Reads an Antigravity account's live quota buckets through `agy -p /usage --output-format json`. */
  readonly readAntigravityQuota?: ((home: string, signal?: AbortSignal) => Promise<AntigravityQuotaReading>) | undefined
}): Promise<UsageCard> => {
  const { account, signal } = input
  switch (account.kind) {
    case 'codex': {
      let home: string
      try {
        home = AccountHomePolicy.codexLayoutFor(account, input.shadowRoot).effectiveHomePath
      } catch (cause) {
        return ProviderUsageModel.emptyUsage('error', cause instanceof Error ? cause.message : 'The Codex home is invalid.')
      }
      return readCodexUsage(home, signal, input.onAuthenticated)
    }
    case 'claude':
      return claudeAccountService.readUsage(ClaudeAccountModel.resolveClaudeConfigDir(account.homePath), signal, input.onAuthenticated)
    case 'commandcode':
      return readCommandCodeUsage(
        {
          keyEnv: account.apiKeyEnv,
          apiBaseUrl: account.apiBaseUrl,
          resolveCredential: input.resolveCredential,
          onAuthenticated: input.onAuthenticated,
          authSource: account.authSource,
        },
        signal,
      )
    case 'github-copilot':
      return readCopilotUsage({ credential: await input.readCopilotCredential?.(account.instanceId), signal, onAuthenticated: input.onAuthenticated })
    case 'cursor':
      return readCursorUsage(account.apiKeyEnv, signal, input.resolveCredential, input.onAuthenticated, account.authSource)
    case 'mistral':
      if (MistralAccountModel.usesCliTransport(account)) {
        return VibeAccountModel.readUsage({
          homePath: account.homePath,
          resolveCredential: input.resolveCredential,
          onAuthenticated: input.onAuthenticated,
          signal,
        })
      }
      return MistralAccountModel.readUsage({
        keyEnv: account.apiKeyEnv,
        authSource: account.authSource,
        resolveCredential: input.resolveCredential,
        onAuthenticated: input.onAuthenticated,
        signal,
      })
    case 'vibe':
      return VibeAccountModel.readUsage({
        homePath: account.homePath,
        resolveCredential: input.resolveCredential,
        onAuthenticated: input.onAuthenticated,
        signal,
      })
    case 'antigravity': {
      const describe = input.describeAntigravity
      if (describe === undefined)
        return ProviderUsageModel.emptyUsage('unsupported', 'Antigravity accounts are read by the AI Accounts Host, which is not running.')
      const home = AntigravityAccountModel.resolveHome(account.homePath)
      const readQuota = input.readAntigravityQuota
      return AntigravityAccountModel.readUsage({
        describe: () => describe(home),
        readQuota: readQuota === undefined ? undefined : () => readQuota(home, signal),
        onAuthenticated: input.onAuthenticated,
      })
    }
    case 'opencode-go': {
      const key = input.resolveCredential === undefined ? CredentialModel.readKeyFromEnv(account.apiKeyEnv) : await input.resolveCredential(account.apiKeyEnv)
      return readOpenCodeUsage(key, signal, input.onAuthenticated)
    }
  }
}
