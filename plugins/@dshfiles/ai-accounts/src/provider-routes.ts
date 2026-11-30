import type { AiAccountsConfig, CodexAccountConfig } from './account-config.js'
import { COMMANDCODE_KIND as CC_KIND, DEFAULT_COMMANDCODE_KEY_ENV } from './commandcode-provider.js'
import { ClaudeAccountModel } from './claude-account.js'
import { CodexHomeError, type CodexHomeLayout } from './codex-home.js'
import { AccountHomePolicy } from './account-home-policy.js'
import { DEFAULT_MISTRAL_KEY_ENV, MISTRAL_KIND as M_KIND, MistralAccountModel } from './mistral-account.js'
import { VIBE_KIND as V_KIND, VibeAccountModel } from './vibe-account.js'
import type { VibeBridge } from './api.js'
import { ANTIGRAVITY_KIND as AG_KIND, AntigravityAccountModel } from './antigravity-account.js'

export const CODEX_KIND = 'codex'
export const OPENCODE_KIND = 'opencode-go'
export const COMMANDCODE_KIND = CC_KIND
export const CLAUDE_KIND = 'claude'
export const GITHUB_COPILOT_KIND = 'github-copilot'
export const MISTRAL_KIND = M_KIND
export const VIBE_KIND = V_KIND
export const ANTIGRAVITY_KIND = AG_KIND

const SLUG_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/

const displayNameFor = (explicit: string, kind: string, instanceId: string): string => {
  const trimmed = explicit.trim()
  if (trimmed.length > 0) return trimmed
  return instanceId === kind ? kind : `${kind} (${instanceId})`
}

export interface CodexRoute {
  readonly kind: typeof CODEX_KIND
  readonly instanceId: string
  readonly displayName: string
  readonly enabled: boolean
  readonly layout: CodexHomeLayout
}

const DEFAULT_KEY_ENV_BY_KIND = {
  [OPENCODE_KIND]: 'OPENCODE_API_KEY',
  [COMMANDCODE_KIND]: DEFAULT_COMMANDCODE_KEY_ENV,
  [MISTRAL_KIND]: DEFAULT_MISTRAL_KEY_ENV,
} as const satisfies Record<KeyedRoute['kind'], string>

export interface KeyedRoute {
  readonly kind: typeof OPENCODE_KIND | typeof COMMANDCODE_KIND | typeof MISTRAL_KIND
  readonly instanceId: string
  readonly displayName: string
  readonly apiKeyEnv: string
  readonly apiBaseUrl: string
  readonly authSource?: 'cli' | 'reference' | undefined
  /** Resolved `VIBE_HOME` for a Mistral account using the Vibe CLI login. */
  readonly home?: string | undefined
  /** Transport bridge for a Mistral account using the Vibe CLI login (`acp` by default). */
  readonly bridge?: VibeBridge | undefined
  readonly enabled: boolean
}

export interface GitHubCopilotRoute {
  readonly kind: typeof GITHUB_COPILOT_KIND
  readonly instanceId: string
  readonly displayName: string
  readonly enabled: boolean
}

export interface ClaudeRoute {
  readonly kind: typeof CLAUDE_KIND
  readonly instanceId: string
  readonly displayName: string
  readonly configDir: string
  readonly apiKeyEnv: string
  readonly enabled: boolean
}

export interface AntigravityRoute {
  readonly kind: typeof ANTIGRAVITY_KIND
  readonly instanceId: string
  readonly displayName: string
  /** Resolved HOME for `agy`; its `.gemini` holds the account's login. */
  readonly home: string
  readonly enabled: boolean
}

/** A route driven by the Vibe CLI: it runs `vibe` with this VIBE_HOME's signed-in session. */
export interface VibeRoute {
  readonly kind: typeof VIBE_KIND
  readonly instanceId: string
  readonly displayName: string
  /** The account's VIBE_HOME, where `vibe --setup` stored the login. */
  readonly home: string
  /** Which transport serves this account: `acp` bridges DSH's tools, `headless` runs `vibe` per step. */
  readonly bridge: VibeBridge
  readonly enabled: boolean
}

export type Route = CodexRoute | KeyedRoute | ClaudeRoute | GitHubCopilotRoute | AntigravityRoute | VibeRoute

/** Routes whose model list is discovered from the account rather than read from a static catalog. */
export type DiscoveringRoute = KeyedRoute | AntigravityRoute | CodexRoute

const shadowHomeFor = (account: CodexAccountConfig, instanceId: string, root: string): string => {
  const explicit = account.shadowHomePath.trim()
  if (explicit.length > 0) return explicit
  // One shadow per account under a single root keeps the T3 trick without
  // making every account restate the path.
  return `${root.replace(/\/$/, '')}/${instanceId}`
}

export interface BuiltRoutes {
  readonly routes: Map<string, Route>
  /** Accounts left out, with the reason: an invalid Codex home, or a provider id another plugin already serves. */
  readonly rejected: readonly string[]
}

export class ProviderRoutes {
  /** An empty instance id means "the driver's own default route". */
  static normalizeInstanceId = (value: string, fallback: string): string => {
    const trimmed = value.trim()
    if (trimmed.length === 0) return fallback
    if (!SLUG_PATTERN.test(trimmed)) {
      throw new TypeError(`Instance id ${JSON.stringify(trimmed)} must start with a letter and use only letters, digits, '-' or '_' (max 64 characters).`)
    }
    return trimmed
  }

  static keyEnvFor = (route: KeyedRoute): string => (route.apiKeyEnv.trim().length > 0 ? route.apiKeyEnv.trim() : DEFAULT_KEY_ENV_BY_KIND[route.kind])

  /**
   * `takenProviders` are provider ids another plugin already registered. DSH rejects a duplicate adapter for the whole
   * registration and fails the boot, so an enabled account on such an id is left out instead.
   */
  static buildRoutes = (config: AiAccountsConfig, options: { readonly takenProviders?: ReadonlySet<string> } = {}): BuiltRoutes => {
    const routes = new Map<string, Route>()
    const rejected: string[] = []
    for (const account of config.codexAccounts) {
      const instanceId = ProviderRoutes.normalizeInstanceId(account.instanceId, CODEX_KIND)
      let layout: CodexHomeLayout
      try {
        layout = AccountHomePolicy.codexLayoutFor(
          {
            instanceId,
            homePath: account.homePath,
            shadowHomePath: shadowHomeFor(account, instanceId, config.codexShadowRoot),
          },
          config.codexShadowRoot,
        )
      } catch (error) {
        if (!(error instanceof CodexHomeError)) throw error
        rejected.push(`${instanceId}: ${error.message}`)
        continue
      }
      routes.set(instanceId, {
        kind: CODEX_KIND,
        instanceId,
        displayName: displayNameFor(account.displayName, CODEX_KIND, instanceId),
        enabled: account.enabled,
        layout,
      })
    }
    for (const account of config.opencodeAccounts) {
      const kind = account.kind === COMMANDCODE_KIND ? COMMANDCODE_KIND : account.kind === MISTRAL_KIND ? MISTRAL_KIND : OPENCODE_KIND
      const instanceId = ProviderRoutes.normalizeInstanceId(account.instanceId, kind)
      routes.set(instanceId, {
        kind,
        instanceId,
        displayName: displayNameFor(account.displayName, kind, instanceId),
        apiKeyEnv: account.apiKeyEnv,
        apiBaseUrl: account.apiBaseUrl,
        authSource: account.authSource,
        ...(kind === MISTRAL_KIND && {
          home: VibeAccountModel.resolveHome(account.homePath ?? ''),
          bridge: MistralAccountModel.bridge(account.bridge),
        }),
        enabled: account.enabled,
      })
    }
    for (const account of config.claudeAccounts) {
      const instanceId = ProviderRoutes.normalizeInstanceId(account.instanceId, CLAUDE_KIND)
      routes.set(instanceId, {
        kind: CLAUDE_KIND,
        instanceId,
        displayName: displayNameFor(account.displayName, CLAUDE_KIND, instanceId),
        configDir: ClaudeAccountModel.resolveClaudeConfigDir(account.configDir),
        apiKeyEnv: account.apiKeyEnv,
        enabled: account.enabled,
      })
    }
    for (const account of config.githubCopilotAccounts) {
      const instanceId = ProviderRoutes.normalizeInstanceId(account.instanceId, GITHUB_COPILOT_KIND)
      routes.set(instanceId, {
        kind: GITHUB_COPILOT_KIND,
        instanceId,
        displayName: displayNameFor(account.displayName, GITHUB_COPILOT_KIND, instanceId),
        enabled: account.enabled,
      })
    }
    for (const account of config.antigravityAccounts) {
      const instanceId = ProviderRoutes.normalizeInstanceId(account.instanceId, ANTIGRAVITY_KIND)
      routes.set(instanceId, {
        kind: ANTIGRAVITY_KIND,
        instanceId,
        displayName: displayNameFor(account.displayName, ANTIGRAVITY_KIND, instanceId),
        home: AntigravityAccountModel.resolveHome(account.home),
        enabled: account.enabled,
      })
    }
    for (const account of config.vibeAccounts) {
      const instanceId = ProviderRoutes.normalizeInstanceId(account.instanceId, VIBE_KIND)
      routes.set(instanceId, {
        kind: VIBE_KIND,
        instanceId,
        displayName: displayNameFor(account.displayName, VIBE_KIND, instanceId),
        home: VibeAccountModel.resolveHome(account.home),
        bridge: account.bridge,
        enabled: account.enabled,
      })
    }
    for (const [instanceId, route] of routes) {
      if (!route.enabled || options.takenProviders?.has(instanceId) !== true) continue
      routes.delete(instanceId)
      rejected.push(`${instanceId}: another plugin already serves provider "${instanceId}"`)
    }
    return { routes, rejected }
  }
}
