import { activateAccountRuntime } from './account-runtime.js'
import { createNativeProviderSwitch } from './native-providers.js'
import { createServingAccountService } from './serving-account.js'
import { servingAccountHostApi } from './serving-account-host.js'
import { threadAccountHostApi } from './thread-account-host.js'
import { configFromAccountsFile } from './account-config.js'
// Brings in the CSS-module declarations a plugin would otherwise restate.
import type {} from '@dshfiles/dshx/client'
import { publishApiEvent } from '@dshfiles/dshx/host'
import { aiAccountsApi } from './api.js'
import { AccountsHostApiModel, accountsHostApi } from './accounts-host-api.js'
import { AccountLoginHostModel, accountLoginHostApi, installAccountLogin } from './account-login-host.js'
import { accountSessionHostApi } from './account-session-host.js'
import { closeModelFallbacks, modelFallbackHostApi, modelFallbacksFor } from './model-fallback-host.js'
import { createModelFallbackRouter } from './model-fallback-router.js'
import type { ModelFallbackStore } from './model-fallback-store.js'
import type { FallbackRoute } from './model-fallback-api.js'
import { readAccountUsage } from './account-usage.js'
import { UsageSnapshot } from './usage-snapshot.js'
import { UsageSnapshotPromiseModel, type UsageSnapshotPromise } from './usage-snapshot-promise.js'
import { UsageHistorySchedule } from './usage-history-schedule.js'
import { UsageHistoryPromiseModel } from './usage-history-promise.js'
import { readCodexUsage } from './usage.js'
import { createCopilotLoginService } from './copilot-login.js'
import { ClaudeAccountModel, claudeAccountService } from './claude-account.js'
import { CLAUDE_CLI_TOKEN, ClaudeCliSessions } from './claude-cli.js'
import { readCommandCodeKey } from './commandcode-usage.js'
import { aiAccountsSettings, type AccountSettingsSnapshot } from './settings.js'
import { AccountSettings } from './account-settings-service.js'
import { shouldUseLunaReserve, withLunaReserve } from './codex-luna-reserve.js'
import { FastModeService, isCodexFastModeModel, withCodexFastMode } from './codex-fast-mode.js'
import { createFastModeUsageHistoryService } from './fast-mode-usage-history.js'
import { modelFastModeHostApi } from './model-fast-mode-host.js'
import { DEFAULT_PRICING_PATH } from './pricing-catalog.js'
import { PricingCatalog } from './pricing-catalog-service.js'
import { PricingCatalogPromiseModel, type PricingCatalogPromise } from './pricing-catalog-promise.js'
import { ModelCatalogs } from './model-catalogs.js'
import { ModelCatalogsPromiseModel, type ModelCatalogsPromise } from './model-catalogs-promise.js'
import { installCostProjection } from './cost-projection.js'
import { AccountHomePolicy } from './account-home-policy.js'
import { AccountProfilesModel, AccountStore, type AccountStoreFile } from './account-store.js'
import { AccountStorePromiseService, type AccountStorePromise } from './account-store-promise.js'
import { createAccountSetupService } from './account-setup-service.js'
import { verifyAccountConnection } from './account-connection-verification.js'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { lstatSync, realpathSync, rmSync } from 'node:fs'
import { aiAccountsTool } from './accounts-tool.js'
import { createUsageHistoryService } from './usage-recorder.js'
import { CommandCodeCapabilities } from './commandcode-capabilities.js'
import { fetchCommandCodeCatalog, createCommandCodeProvider } from './commandcode-provider.js'
import { CredentialModel, resolveKeyFromContext } from './credentials.js'
import { fetchOpenCodeGoCatalog } from './opencode-go-catalog.js'
import { MistralAccountModel } from './mistral-account.js'
import { DshxPlugin, HostContext } from '@dshfiles/dshx/effect'
import { HostApis } from '@dshfiles/dshx/effect/host-apis'
import { AccountsPlatformLive } from './platform-layer.js'
import { AccountLocks } from './account-locks.js'
import type { Context } from '@deepseek-ai/cordis'
import { Effect, Layer, Stream, SubscriptionRef } from 'effect'
import { openaiCodexProvider } from '@earendil-works/pi-ai/providers/openai-codex'
import { opencodeGoProvider } from '@earendil-works/pi-ai/providers/opencode-go'
import { createMistralProvider } from './mistral-provider.js'
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic'
import { createProvider } from '@earendil-works/pi-ai'
import { githubCopilotProvider } from '@earendil-works/pi-ai/providers/github-copilot'
import { createCopilotCredentialsService } from './copilot-credentials.js'
import { GITHUB_COPILOT_KIND } from './provider-routes.js'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { AdapterRegistrationHandle, DirectoryRegistrationHandle, GenerateOptions } from '@deepseek-ai/dsh-llm'
// Value imports, not `import type {}`: an empty type-only import is elided and
// never loads the package's cordis module augmentation, which is what makes
// `ctx.on('llm/stream')` and the agent-scoped listeners typecheck here.
import { LlmError, resolveImageAttachmentAccess } from '@deepseek-ai/dsh-llm'
import type { ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { AccountPool } from './account-pool.js'
import { RequestRouting, type RoutingWorld } from './request-routing.js'
import { RequestRoutingHooks } from './request-routing-promise.js'
import { FailureRecoveryModel } from './failure-recovery.js'
import { ExtraUsageGuardModel } from './extra-usage-guard.js'
import { RequestAccountRouting } from './request-account-routing.js'
import { randomUUID } from 'node:crypto'
import { CodexCredentialStore } from './codex-credential.js'
import { CodexModelCatalog } from './codex-model-catalog.js'
import { createQuotaContinuationService } from './quota-continuation.js'
import { createQuotaFailureLog } from './quota-failure-log.js'
import { watchUnseenQuotaTurnEnds } from './quota-turn-end-watch.js'
import { QuotaAttention } from './quota-attention-promise.js'
import { ProviderProfileModel, EffortPinnedAdapter } from './provider-profile.js'
import { DeclaredRetryAfter } from './provider-retry-after.js'
import { AccountModelSettingsModel } from './account-model-settings.js'
import {
  ANTIGRAVITY_KIND,
  CLAUDE_KIND,
  COMMANDCODE_KIND,
  CODEX_KIND,
  MISTRAL_KIND,
  OPENCODE_KIND,
  VIBE_KIND,
  ProviderRoutes,
  type CodexRoute,
  type DiscoveringRoute,
  type Route,
} from './provider-routes.js'
import { AntigravityAcpSessions } from './antigravity-acp.js'
import { ANTIGRAVITY_CLI_TOKEN, AntigravityAccountModel } from './antigravity-account.js'
import { createAntigravityProvider } from './antigravity-provider.js'
import { VibeAccountModel } from './vibe-account.js'
import { VIBE_CLI_TOKEN, VibeCliSessions } from './vibe-cli.js'
import { createVibeAcpProvider, createVibeProvider } from './vibe-provider.js'
import { VibeAcpSessions, vibeBuiltinAuthorizer } from './vibe-acp.js'
import { CliProcesses, CliProcessesPromiseModel, type CliProcessesPromise } from './cli-processes.js'

/**
 * Per-account Codex and OpenCode Go provider instances for DeepSeek Harness.
 *
 * Every configured account becomes its own LLM route, so the model picker offers
 * `codex` plus `codex_personal`, `codex_work`, and so on, each reading a
 * different login. One `PiAiAdapter` serves all of them.
 *
 * Driver kinds (`codex`, `opencode-go`) stay separate from instance slugs so one
 * driver can run several accounts at once. That split is T3 Code's
 * `ProviderDriverKind` / `ProviderInstanceId` pair, and it is what lets
 * `registerAdapter` take every route in a single call.
 *
 * Account layout and the shadow-home trick follow T3 Code's
 * `provider/Drivers/CodexHomeLayout.ts`.
 */

/** A Luna Reserve switch outlives a stale usage card for this long, then the card decides again. */
const LUNA_RESERVE_HOLD_MS = 60 * 60_000

interface AccountsHostActivation {
  /** What request routing decides with; absent when the Host has no LLM runtime. */
  readonly world: RoutingWorld | undefined
}

/**
 * The imperative account Host still being split into services: everything it starts registers its release in
 * `onRelease`, which the plugin Scope runs in reverse order when the plugin unloads.
 */
const startAccountsHost = (input: {
  readonly ctx: Context
  readonly readSettings: () => AccountSettingsSnapshot
  readonly store: AccountStorePromise
  readonly pool: AccountPool['Service']
  readonly routing: RequestRouting['Service']
  readonly usage: UsageSnapshotPromise
  readonly usageHistory: { readonly collectNow: () => Promise<number> }
  readonly pricing: PricingCatalogPromise
  readonly modelCatalogs: ModelCatalogsPromise
  readonly antigravity: CliProcessesPromise
  readonly onRelease: (release: () => void) => void
}): AccountsHostActivation => {
  const { ctx, readSettings, store, onRelease } = input
  const pool = input.pool.view
  const resolveCredential = resolveKeyFromContext(ctx)
  const runtime = activateAccountRuntime(ctx)
  runtime.nativeProviders = createNativeProviderSwitch()
  runtime.pricing = input.pricing
  onRelease(() => {
    if (runtime.pricing === input.pricing) delete runtime.pricing
  })
  const servingAccount = createServingAccountService(ctx)
  runtime.servingAccount = servingAccount
  onRelease(() => {
    if (runtime.servingAccount === servingAccount) delete runtime.servingAccount
    void servingAccount.close().catch(() => ctx.logger.warn('ai-accounts: serving account storage could not close cleanly'))
  })
  const copilotCredentialReader = createCopilotCredentialsService(ctx.get('credentials')).read
  runtime.accountSetup = createAccountSetupService({
    store,
    resolveCredential,
    observeExisting: async draft => {
      const file = await store.readAccountFile()
      return (
        await AccountProfilesModel.buildAccountsFile(
          { ...file, accounts: [draft] },
          [],
          resolveCredential,
          async id => (await copilotCredentialReader(id)) !== undefined,
          runtime.antigravity?.describe,
        )
      ).accounts[0]
    },
    verify: request => {
      const pendingHome = request.method === 'device' ? runtime.accountLogin?.pendingHome(request.account.instanceId) : undefined
      return verifyAccountConnection({
        ...request,
        readCopilotCredential: async id => runtime.copilotLogin?.readPending(id) ?? copilotCredentialReader(id),
        describeAntigravity: runtime.antigravity?.describe,
        ...(pendingHome !== undefined && {
          readAccountUsage: async (probe: Parameters<typeof readAccountUsage>[0]) =>
            probe.account.kind === 'codex' ? readCodexUsage(pendingHome, probe.signal, probe.onAuthenticated) : readAccountUsage(probe),
        }),
      })
    },
    saveKey: async (reference, _owner, value, accepted) => {
      if (!accepted()) throw new Error('Account connection cancelled.')
      // This private reference was never published before verification. Native ownership keeps all later edits/metadata in parity.
      const ref = credentialRef(reference)
      const information = await ctx.credentials.describe(ref)
      if (information.configured || !information.writable) throw new Error('The private connection reference is already owned or is not writable.')
      await ctx.credentials.set(ref, value)
    },
    adoptCredential: async id => {
      await runtime.accountLogin?.commitPending(id)
      await runtime.copilotLogin?.commitPending(id)
    },
    cancelLogin: id => {
      runtime.accountLogin?.cancel(id)
      runtime.copilotLogin?.cancel(id)
    },
    settleLogin: async id => {
      await runtime.accountLogin?.settledAccount(id)
    },
    cleanupCandidate: async draft => {
      await runtime.accountLogin?.settledAccount(draft.instanceId)
      const file = await store.readAccountFile()
      if (
        file.accounts.some(
          account =>
            AccountHomePolicy.containsConfiguredHome(draft.homePath, account.homePath) ||
            AccountHomePolicy.containsConfiguredHome(draft.homePath, account.shadowHomePath),
        )
      )
        return
      if (draft.kind !== 'codex' && draft.kind !== 'claude') return
      const path = draft.homePath
      if (!AccountHomePolicy.isManagedSetupHome(path, draft.kind)) return
      try {
        // Check exact trusted absolute target and all resolved ancestors before recursive removal.
        if (realpathSync(path) !== path || !lstatSync(path).isDirectory()) throw new Error('Unsafe pending account home')
        rmSync(path, { recursive: true, force: true })
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
      }
    },
    onCommit: async () => {
      runtime.usageCache?.invalidate()
      await runtime.refreshRoutes?.()
    },
  })
  installAccountLogin(ctx, store)
  const usageHistory = createUsageHistoryService(ctx)
  const fastModeUsageHistory = createFastModeUsageHistoryService(ctx, {
    readRetentionDays: async () => (await usageHistory.readSettings()).retentionDays,
  })
  runtime.fastModeUsageHistory = fastModeUsageHistory
  runtime.scheduler = input.usageHistory
  // 30 s: long enough that the page, footer and edge overlay share one sweep,
  // short enough that a manual reload still feels live.
  onRelease(() => {
    if (runtime.scheduler === input.usageHistory) delete runtime.scheduler
    if (runtime.fastModeUsageHistory === fastModeUsageHistory) delete runtime.fastModeUsageHistory
    void usageHistory.close().catch(() => ctx.logger.warn('ai-accounts: usage history storage could not close cleanly'))
    void fastModeUsageHistory.close().catch(() => ctx.logger.warn('ai-accounts: Fast mode usage storage could not close cleanly'))
  })
  runtime.usageCache = input.usage
  installCostProjection(ctx)
  let fallbackStore: ModelFallbackStore | undefined
  void modelFallbacksFor(ctx)
    .then(store => {
      fallbackStore = store
    })
    .catch(() => ctx.logger.warn('ai-accounts: model fallback storage could not open; threads keep account-level fail-over'))
  onRelease(() => {
    void closeModelFallbacks().catch(() => ctx.logger.warn('ai-accounts: model fallback storage could not close cleanly'))
  })
  // Every quota-recovery decision lands in this bounded journal, so a thread that never resumed is explainable after a restart.
  const quotaFailureLog = createQuotaFailureLog(ctx)
  runtime.quotaFailureLog = quotaFailureLog
  const stopTurnEndWatch = watchUnseenQuotaTurnEnds(ctx, quotaFailureLog)
  const quotaContinuations = createQuotaContinuationService({
    context: ctx,
    readResetAt: accountId => AccountsHostApiModel.readQuotaResetAt(ctx, store, accountId),
    failureLog: quotaFailureLog,
  })
  runtime.quotaContinuations = quotaContinuations
  const stopQuotaContinuations = quotaContinuations.start()
  // Browsers read the recoveries again on this event instead of polling for one that may never come.
  const stopContinuationEvents = quotaContinuations.onChange(() => {
    publishApiEvent(ctx, aiAccountsApi, 'quotaContinuationsChanged', {}).catch((error: unknown) =>
      ctx.logger.warn(`ai-accounts: quota recovery change event refused: ${String(error)}`),
    )
  })
  onRelease(() => {
    stopContinuationEvents()
    stopQuotaContinuations()
    if (runtime.quotaContinuations === quotaContinuations) delete runtime.quotaContinuations
    void quotaContinuations.close().catch(() => ctx.logger.warn('ai-accounts: quota recovery storage could not close cleanly'))
    stopTurnEndWatch()
    if (runtime.quotaFailureLog === quotaFailureLog) delete runtime.quotaFailureLog
    void quotaFailureLog.close().catch(() => ctx.logger.warn('ai-accounts: quota failure log could not close cleanly'))
  })
  // The store layer read the file before activation, so routes exist by the time the plugin is active.
  const initialFile = store.current()
  let config = configFromAccountsFile(initialFile)
  let routes = ProviderRoutes.buildRoutes(config).routes
  let profiles = new Map<string, ResolvedPiAiProviderProfile>()
  const fastMode = new FastModeService({
    isEnabledByDefault: () => readSettings().fastModeDefault,
    isAvailable: route => {
      if (routes.get(route.provider)?.kind !== CODEX_KIND) return false
      const model = profiles
        .get(route.provider)
        ?.piProvider?.getModels()
        .find(candidate => candidate.id === route.model)
      return model !== undefined && isCodexFastModeModel(model)
    },
    isLiveSession: sessionId => ctx.agents.get(SessionId(sessionId)) !== undefined,
    recordUsage: fastModeUsageHistory.record,
    onUsageError: error => ctx.logger.warn('ai-accounts: Fast mode usage could not be persisted (%s)', error instanceof Error ? error.name : 'unknown error'),
  })
  runtime.fastMode = fastMode
  const registerFastModeCleanup = (agent: Agent): void => {
    agent.ctx.effect(() => () => fastMode.delete(agent.id), 'ai-accounts: Fast mode session state')
  }
  for (const agent of ctx.agents.list()) registerFastModeCleanup(agent)
  ctx.on('agent/created', ({ agent }) => {
    registerFastModeCleanup(agent)
    return undefined
  })
  const copilotLogin = createCopilotLoginService({
    credentials: ctx.credentials,
    isCopilotAccount: instanceId =>
      store.current().accounts.some(account => account.instanceId === instanceId && account.kind === 'github-copilot') ||
      runtime.accountSetup?.candidate(instanceId)?.kind === 'github-copilot',
    isPendingAccount: instanceId => runtime.accountSetup?.candidate(instanceId) !== undefined,
    onChange: () => runtime.usageCache?.invalidate(),
  })
  runtime.copilotLogin = copilotLogin

  const codexUpstream = openaiCodexProvider()
  const codexFastUpstream = withCodexFastMode({ upstream: codexUpstream, fastMode })
  const opencodeUpstream = opencodeGoProvider()
  // Mistral plan and pay-as-you-go keys share one transport: `api.mistral.ai/v1/chat/completions` with x-affinity.
  const mistralUpstream = createMistralProvider()
  const claudeUpstream = anthropicProvider()
  const claudeCli = new ClaudeCliSessions({
    configDir: provider => {
      const route = routes.get(provider)
      return route?.kind === CLAUDE_KIND ? route.configDir : ClaudeAccountModel.resolveClaudeConfigDir('')
    },
  })
  onRelease(() => claudeCli.dispose())
  // Same catalog as the Messages API; requests run through the account's Claude Code CLI login (see claude-cli.ts).
  const claudeCliUpstream = createProvider({
    id: claudeUpstream.id,
    name: 'Claude Code',
    auth: claudeUpstream.auth,
    models: claudeUpstream.getModels(),
    api: {
      stream: (model, context, options) => claudeCli.stream(model, context, options),
      streamSimple: (model, context, options) => claudeCli.stream(model, context, options),
    },
  })
  // Google AI plans serve only Google's own Antigravity CLI; requests run through one `agy acp` per conversation.
  const describeAntigravity = (home: string) => AntigravityAccountModel.describe({ home, processes: input.antigravity })
  const readAntigravityQuota = (home: string, signal?: AbortSignal) => AntigravityAccountModel.readQuota({ home, processes: input.antigravity, signal })
  runtime.antigravity = { describe: describeAntigravity, readQuota: readAntigravityQuota }
  onRelease(() => {
    if (runtime.antigravity?.describe === describeAntigravity) delete runtime.antigravity
  })
  const antigravityCli = new AntigravityAcpSessions({
    processes: input.antigravity,
    home: provider => {
      const route = routes.get(provider)
      return route?.kind === ANTIGRAVITY_KIND ? route.home : AntigravityAccountModel.resolveHome('')
    },
  })
  onRelease(() => void antigravityCli.dispose())
  const antigravityUpstream = createAntigravityProvider(antigravityCli)
  // Mistral's Vibe allowance is reachable only by the CLI itself, so a Vibe account — and a Mistral account signed in
  // through Mistral Vibe login (`authSource === 'cli'`) — runs `vibe` with its signed-in VIBE_HOME instead of sending
  // HTTP: `vibe-acp` holds one process per conversation and bridges DSH's tools, or headless `vibe` runs once per step
  // without them (see vibe-acp.ts and vibe-cli.ts).
  const isMistralCliRoute = (route: Route | undefined): boolean => route?.kind === MISTRAL_KIND && MistralAccountModel.usesCliTransport(route)
  const vibeHome = (provider: string) => {
    const route = routes.get(provider)
    if (route?.kind === VIBE_KIND) return route.home
    if (route?.kind === MISTRAL_KIND && MistralAccountModel.usesCliTransport(route)) return route.home ?? VibeAccountModel.resolveHome('')
    return ''
  }
  const vibeCli = new VibeCliSessions({ home: vibeHome })
  onRelease(() => vibeCli.dispose())
  const vibeCliUpstream = createVibeProvider({ upstream: mistralUpstream, sessions: vibeCli })
  const vibeAcp = new VibeAcpSessions({
    processes: input.antigravity,
    home: vibeHome,
    settings: () => readSettings().vibe,
    authorizeBuiltin: vibeBuiltinAuthorizer({
      session: sessionId => {
        const agent = ctx.agents.get(SessionId(sessionId))
        if (agent === undefined) return undefined
        const policy = ctx.get('sandboxPolicy')?.resolve({ session: agent.session })
        return {
          fileMode: policy?.mode,
          writableRoots: policy === undefined ? [] : [policy.workspaceRoot, ...(policy.additionalWritableRoots ?? [])],
          ask: async ask => {
            const approval = ctx.get('approval')
            return (
              approval !== undefined && (await approval.request({ agent, toolName: ask.toolName, reason: ask.reason, signal: ask.signal })) === 'allowed-once'
            )
          },
        }
      },
    }),
  })
  onRelease(() => void vibeAcp.dispose())
  const vibeAcpUpstream = createVibeAcpProvider({ upstream: mistralUpstream, sessions: vibeAcp })
  const githubCopilotUpstream = githubCopilotProvider()
  const declaredRetryAfter = new DeclaredRetryAfter()
  /** Codex accounts a quota failure sent to Luna Reserve ahead of their usage card, until this time. */
  const lunaReserveHolds = new Map<string, number>()
  const lunaReserveHeld = (id: string, now: number): boolean => (lunaReserveHolds.get(id) ?? 0) > now
  const catalogState = input.modelCatalogs
  /** The largest window per model each Codex account's backend disclosed at its last successful discovery. */
  const maxContextWindows = new Map<string, ReadonlyMap<string, number>>()
  const maxContextWindowsFor = (instanceId: string): ReadonlyMap<string, number> => maxContextWindows.get(instanceId) ?? new Map()
  runtime.maxContextWindows = maxContextWindowsFor
  onRelease(() => {
    if (runtime.maxContextWindows === maxContextWindowsFor) delete runtime.maxContextWindows
  })
  const sameDiscoveringRoute = (candidate: Route | undefined, expected: DiscoveringRoute): boolean => {
    if (candidate === undefined || !candidate.enabled) return false
    if (expected.kind === ANTIGRAVITY_KIND) return candidate.kind === ANTIGRAVITY_KIND && candidate.home === expected.home
    if (expected.kind === CODEX_KIND) return candidate.kind === CODEX_KIND && candidate.layout.effectiveHomePath === expected.layout.effectiveHomePath
    if (expected.kind === COMMANDCODE_KIND) {
      return (
        candidate.kind === COMMANDCODE_KIND &&
        candidate.apiBaseUrl === expected.apiBaseUrl &&
        candidate.apiKeyEnv === expected.apiKeyEnv &&
        candidate.authSource === expected.authSource
      )
    }
    return (
      (candidate.kind === OPENCODE_KIND || candidate.kind === MISTRAL_KIND) &&
      candidate.kind === expected.kind &&
      !isMistralCliRoute(candidate) &&
      candidate.apiBaseUrl === expected.apiBaseUrl &&
      candidate.apiKeyEnv === expected.apiKeyEnv &&
      candidate.authSource === expected.authSource
    )
  }
  // Each keyed provider is built with its own base and key variable, so two
  // Command Code accounts can point at different deployments.
  const keyedUpstream = (route: Exclude<DiscoveringRoute, { readonly kind: typeof ANTIGRAVITY_KIND | typeof CODEX_KIND }>) =>
    route.kind === COMMANDCODE_KIND
      ? createCommandCodeProvider({
          baseUrl: route.apiBaseUrl,
          keyEnv: route.apiKeyEnv,
          authSource: route.authSource,
          resolveCredential,
          readFallbackKey: () => readCommandCodeKey(route.apiKeyEnv, resolveCredential, route.authSource),
        })
      : route.kind === MISTRAL_KIND
        ? mistralUpstream
        : opencodeUpstream
  // Per-account, per-model default efforts, read from the same file as the
  // routes so a pin can never outlive the account that declared it.
  //
  // The pin is applied as a pi-ai model override rather than in the request
  // waterfall: a loop-built request arrives deep-frozen and `next()` takes no
  // replacement, so the request cannot be edited here. The adapter's own
  // default is the seam DSH materializes defaults through, so a pin applies
  // whenever the caller did not choose an effort.
  // Curation comes from the same file, so a hidden model cannot outlive the
  // account that hid it.
  const buildProfiles = (
    nextRoutes: ReadonlyMap<string, Route>,
    sourceFile: AccountStoreFile,
    forEditing = false,
  ): Map<string, ResolvedPiAiProviderProfile> => {
    const enabled = [...nextRoutes].filter(([, route]) => route.enabled || forEditing)
    const settings = new Map(
      sourceFile.accounts.map(account => [
        ProviderRoutes.normalizeInstanceId(account.instanceId, account.kind),
        forEditing
          ? { ...account, reasoningDefaults: {}, defaultReasoningEffort: null, hiddenModelIds: [], favoriteModelIds: [], modelOrder: [] }
          : AccountModelSettingsModel.effectiveModelSettings(account),
      ]),
    )

    const overrides = new Map(
      sourceFile.accounts.map(account => [ProviderRoutes.normalizeInstanceId(account.instanceId, account.kind), account.contextWindowOverrides] as const),
    )
    const overridesFor = (id: string) => overrides.get(id)

    const upstreamFor = (id: string, route: Route) => {
      if (route.kind === CODEX_KIND) {
        return withLunaReserve({
          upstream: codexFastUpstream,
          onReserve: () =>
            readSettings().lunaReserveRouting &&
            (lunaReserveHeld(id, Date.now()) ||
              shouldUseLunaReserve(runtime.usageCache?.latest()?.cards.find(card => card.instanceId === id)?.usage, Date.now())),
        })
      }
      if (route.kind === CLAUDE_KIND) return ClaudeAccountModel.usesCliTransport(route) ? claudeCliUpstream : claudeUpstream
      if (route.kind === VIBE_KIND) return route.bridge === 'acp' ? vibeAcpUpstream : vibeCliUpstream
      if (route.kind === MISTRAL_KIND && MistralAccountModel.usesCliTransport(route)) {
        return route.bridge === 'headless' ? vibeCliUpstream : vibeAcpUpstream
      }
      if (route.kind === GITHUB_COPILOT_KIND) return githubCopilotUpstream
      if (route.kind === ANTIGRAVITY_KIND) return antigravityUpstream
      return keyedUpstream(route)
    }

    return new Map<string, ResolvedPiAiProviderProfile>(
      enabled.map(([id, route]) => [
        id,
        ProviderProfileModel.buildProfile({
          upstream: upstreamFor(id, route),
          onResponse: response => declaredRetryAfter.observe(id, response, Date.now()),
          cacheRetention: () => readSettings().promptCacheRetention,
          provider: id,
          displayName: route.displayName,
          ...settings.get(id),
          additionalModelIds: settings.get(id)?.additionalModelIds ?? [],
          discoveredModels: isMistralCliRoute(route) ? [] : (catalogState.discovered(id) ?? []),
          // The Codex backend is the authority over pi-ai's static windows.
          discoveryRefinesCatalog: route.kind === CODEX_KIND,
          // Window overrides are not curation: they apply while the account inherits its provider's model settings.
          // The editor reads the provider default, so it builds without them.
          contextWindowOverrides: forEditing ? undefined : overridesFor(id),
          maxContextWindows: maxContextWindowsFor(id),
        }),
      ]),
    )
  }

  const buildReasoningDefaults = (): Map<string, Readonly<Record<string, string>>> =>
    new Map([...profiles].map(([id, profile]) => [id, ProviderProfileModel.reasoningDefaultsForProfile(profile)]))

  profiles = buildProfiles(routes, initialFile)
  runtime.longCacheMinutes = (provider, model) => {
    const route = routes.get(provider)
    if (
      route === undefined ||
      route.kind === VIBE_KIND ||
      isMistralCliRoute(route) ||
      (route.kind === CLAUDE_KIND && ClaudeAccountModel.usesCliTransport(route))
    )
      return null
    const candidate = profiles
      .get(provider)
      ?.piProvider?.getModels()
      .find(item => item.id === model)
    if (candidate === undefined) return null
    const compat = candidate.compat
    const supportsLong = compat !== undefined && 'supportsLongCacheRetention' in compat && compat.supportsLongCacheRetention === false ? false : undefined
    if (supportsLong === false) return null
    if (candidate.api === 'anthropic-messages') return 60
    if (candidate.api === 'openai-responses')
      return compat !== undefined && 'supportsExplicitPromptCacheMode' in compat && compat.supportsExplicitPromptCacheMode === true ? 30 : 1_440
    return null
  }
  const reasoningDefaults = buildReasoningDefaults()

  runtime.accounts = { config, pool }

  const modelForRoute = (provider: string, modelId: string) =>
    profiles
      .get(provider)
      ?.piProvider?.getModels()
      .find(candidate => candidate.id === modelId)
  const modelsCompatible = (sourceProvider: string, candidateProvider: string, modelId: string): boolean => {
    const source = modelForRoute(sourceProvider, modelId)
    const candidate = modelForRoute(candidateProvider, modelId)
    if (source === undefined || candidate === undefined) return false
    return (
      source.api === candidate.api &&
      source.reasoning === candidate.reasoning &&
      source.contextWindow === candidate.contextWindow &&
      source.maxTokens === candidate.maxTokens &&
      JSON.stringify([...source.input].sort()) === JSON.stringify([...candidate.input].sort()) &&
      JSON.stringify(source.inputLimits ?? null) === JSON.stringify(candidate.inputLimits ?? null) &&
      JSON.stringify(source.thinkingLevelMap ?? null) === JSON.stringify(candidate.thinkingLevelMap ?? null)
    )
  }
  const fallbackAvailable = (route: { readonly provider: string }, now: number): boolean =>
    routes.has(route.provider)
      ? pool.isHealthy(route.provider, now)
      : (ctx
          .get('llm')
          ?.listProviders()
          .some(provider => provider.id === route.provider) ?? false)
  // A Codex or OpenCode Go account fails over to its sibling accounts with the same model, one rung each.
  // Claude never joins a family: it neither falls back nor is a fail-over target.
  const familySiblings = (input: { readonly provider: string; readonly model: string | undefined }): readonly FallbackRoute[] | undefined => {
    const model = input.model
    if (model === undefined || model === '') return undefined
    const settings = readSettings().recovery
    return RequestAccountRouting.failoverAccountIds({
      from: input.provider,
      model,
      routes,
      distribution: pool.distribution(),
      usageOrder: settings.usageOrder,
      hiddenAccountIds: settings.hiddenUsageAccounts,
      modelsCompatible,
    }).map(provider => ({ provider, model }))
  }
  const fallbackRouter = createModelFallbackRouter({
    store: () => fallbackStore,
    distribution: () => pool.distribution(),
    available: fallbackAvailable,
    siblings: familySiblings,
    stalledStreamFallback: () => readSettings().recovery.stalledStreamFallback,
    onError: message => ctx.logger.warn(`ai-accounts: ${message}`),
  })
  runtime.modelFallbackRouter = fallbackRouter
  onRelease(() => {
    if (runtime.modelFallbackRouter === fallbackRouter) delete runtime.modelFallbackRouter
  })
  const recovery = FailureRecoveryModel.create({
    pool,
    isAccountRoute: provider => routes.has(provider),
    readPolicy: () => readSettings().recovery.policy,
    failoverCandidates: ({ from, model }) => {
      const settings = readSettings().recovery
      return RequestAccountRouting.failoverAccountIds({
        from,
        model,
        routes,
        distribution: pool.distribution(),
        usageOrder: settings.usageOrder,
        hiddenAccountIds: settings.hiddenUsageAccounts,
        modelsCompatible,
      })
    },
    lunaReserve: {
      available: id => {
        if (routes.get(id)?.kind !== CODEX_KIND || !readSettings().lunaReserveRouting) return false
        const now = Date.now()
        const usage = runtime.usageCache?.latest()?.cards.find(card => card.instanceId === id)?.usage
        if (lunaReserveHeld(id, now) || shouldUseLunaReserve(usage, now)) return false
        if (usage === undefined || usage.status !== 'ok') return true
        return usage.windows.some(window => window.reserve === true && Math.round(window.percentRemaining) > 0)
      },
      engage: id => {
        lunaReserveHolds.set(id, Date.now() + LUNA_RESERVE_HOLD_MS)
        runtime.usageCache?.invalidate()
      },
    },
    chain: {
      candidates: ({ conversationKey, current, now, stalled }) => fallbackRouter.candidates({ sessionId: conversationKey, current, now, stalled }),
      bind: ({ conversationKey, to }) => fallbackRouter.bind({ sessionId: conversationKey, to }),
    },
    newRetryId: () => randomUUID(),
  })
  runtime.releaseRetryWait = input.routing.releaseRetryWait
  const accountForRequest = (options: GenerateOptions): string => input.routing.wireAccountFor(options, { routes: () => routes, modelsCompatible })

  const llm = ctx.get('llm')
  if (llm === undefined) return { world: undefined }
  const copilotCredentials = createCopilotCredentialsService(ctx.get('credentials'))

  const adapter = new EffortPinnedAdapter(
    {
      profiles: () => profiles,
      resolveApiKey: async provider => {
        const route = routes.get(provider)
        if (route === undefined) return undefined
        if (route.kind === CODEX_KIND) return undefined
        if (route.kind === GITHUB_COPILOT_KIND) return undefined
        if (route.kind === ANTIGRAVITY_KIND) return ANTIGRAVITY_CLI_TOKEN
        if (route.kind === VIBE_KIND) return VIBE_CLI_TOKEN
        if (route.kind === CLAUDE_KIND) {
          if (ClaudeAccountModel.usesCliTransport(route)) return CLAUDE_CLI_TOKEN
          try {
            return await claudeAccountService.resolveInferenceToken({
              configDir: route.configDir,
              keyEnv: route.apiKeyEnv,
              now: Date.now(),
              resolveCredential,
            })
          } catch (cause) {
            throw new LlmError(cause instanceof Error ? cause.message : `No Claude login for '${provider}'.`, 'MISSING_CREDENTIAL')
          }
        }
        // Keyed providers read the variable their own account names, so several
        // subscriptions live in the vault without any value in the accounts file.
        const named = ProviderRoutes.keyEnvFor(route)
        if (route.kind === MISTRAL_KIND) {
          if (MistralAccountModel.usesCliTransport(route)) return VIBE_CLI_TOKEN
          const mistralKey = await MistralAccountModel.readKey(route.apiKeyEnv, resolveCredential, route.authSource)
          if (mistralKey.length === 0) {
            throw new LlmError(`No Mistral key for '${provider}'. Run \`vibe --setup\` on the Host, or store ${named} for this account.`, 'MISSING_CREDENTIAL')
          }
          return mistralKey
        }
        const namedKey = route.kind === COMMANDCODE_KIND ? await readCommandCodeKey(named, resolveCredential, route.authSource) : await resolveCredential(named)
        const key = route.authSource === undefined ? namedKey || config.opencodeApiKey.trim() : namedKey
        if (key.length === 0) {
          throw new LlmError(`No key for '${provider}'. Export ${named}, or set a shared key on the entry.`, 'MISSING_CREDENTIAL')
        }
        return key
      },
      resolveAttachments: () => ctx.get('attachments'),
      resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(attachments, hostPath => ctx.get('fs')?.processPathFromHostPath(hostPath), ref),
      auth: {
        credentials: {
          read: async provider => {
            const route = routes.get(provider)
            if (route?.kind === GITHUB_COPILOT_KIND) return copilotCredentials.read(route.instanceId)
            if (route === undefined || route.kind !== CODEX_KIND) return undefined
            return CodexCredentialStore.forLayout(route.layout).read()
          },
          list: async () =>
            [...routes]
              .filter(([, route]) => route.kind === CODEX_KIND || route.kind === GITHUB_COPILOT_KIND)
              .map(([id]) => ({ providerId: id, type: 'oauth' as const })),
          modify: async (provider, mutate) => {
            const route = routes.get(provider)
            if (route?.kind === GITHUB_COPILOT_KIND) {
              return copilotCredentials.modify({
                instanceId: route.instanceId,
                mutate: async current => {
                  const next = await mutate(current)
                  if (next !== undefined && next.type !== 'oauth') throw new LlmError('GitHub Copilot uses OAuth credentials.', 'INVALID_CREDENTIAL')
                  return next
                },
              })
            }
            if (route === undefined || route.kind !== CODEX_KIND) {
              throw new LlmError('Codex credentials are owned by Codex CLI', 'NO_CREDENTIAL_STORE')
            }
            return CodexCredentialStore.forLayout(route.layout).modify(mutate)
          },
          delete: async provider => {
            const route = routes.get(provider)
            if (route?.kind === GITHUB_COPILOT_KIND) {
              await copilotCredentials.remove(route.instanceId)
              return
            }
            throw new LlmError('Codex credentials are owned by Codex CLI', 'NO_CREDENTIAL_STORE')
          },
        },
        authContext: {
          env: async () => undefined,
          fileExists: async () => false,
        },
      },
    },
    {
      reasoningDefaults,
      fastMode,
      routeFor: accountForRequest,
      declaredRetryAfter,
      imageRequestPricing: (provider, model) =>
        routes.get(provider)?.kind === COMMANDCODE_KIND ? CommandCodeCapabilities.imageRequestPricing(model) : undefined,
    },
  )

  runtime.modelCatalogForEditing = async instanceId => {
    const editingProfiles = buildProfiles(routes, await store.readAccountFile(), true)
    const catalogAdapter = new EffortPinnedAdapter(
      {
        profiles: () => editingProfiles,
        resolveApiKey: async () => undefined,
        auth: {
          credentials: { read: async () => undefined, list: async () => [], modify: async () => undefined, delete: async () => undefined },
          authContext: { env: async () => undefined, fileExists: async () => false },
        },
      },
      { reasoningDefaults: new Map(), fastMode },
    )
    const profile = editingProfiles.get(instanceId)
    const models = profile?.piProvider?.getModels() ?? []
    const nativeIds = profile === undefined ? new Set<string>() : ProviderProfileModel.nativeModelIdsForProfile(profile)
    const discoveredIds = new Set((catalogState.discovered(instanceId) ?? []).map(discovered => discovered.id))
    const maxima = maxContextWindowsFor(instanceId)
    return Promise.all(
      models.map(async model => {
        const max = maxima.get(model.id)
        return {
          ...(await catalogAdapter.resolveModel(instanceId, model.id)),
          accountAdditional: !nativeIds.has(model.id) && !discoveredIds.has(model.id),
          defaultContextWindow: model.contextWindow,
          ...(max !== undefined && { maxContextWindow: max }),
        }
      }),
    )
  }

  const discoversModels = (route: Route): route is DiscoveringRoute =>
    route.kind === COMMANDCODE_KIND ||
    route.kind === OPENCODE_KIND ||
    (route.kind === MISTRAL_KIND && !MistralAccountModel.usesCliTransport(route)) ||
    route.kind === ANTIGRAVITY_KIND ||
    route.kind === CODEX_KIND
  /** The plan's listed models from the Codex backend, with the login a request would use (refreshed when stale). */
  const discoverCodexModels = async (id: string, route: CodexRoute, signal: AbortSignal) => {
    try {
      const credential = await CodexModelCatalog.credential({
        store: CodexCredentialStore.forLayout(route.layout),
        refresh: (current, refreshSignal) => {
          const oauth = codexUpstream.auth.oauth
          if (oauth === undefined) throw new LlmError('This pi-ai build cannot refresh a Codex login. Sign in again from AI Accounts.', 'MISSING_CREDENTIAL')
          return oauth.refresh(current, refreshSignal)
        },
        signal,
      })
      const entries = await CodexModelCatalog.fetch({ ...credential, signal })
      maxContextWindows.set(id, new Map(entries.flatMap(entry => (entry.maxContextWindow === undefined ? [] : [[entry.id, entry.maxContextWindow] as const]))))
      return entries.map(CodexModelCatalog.toDiscovered)
    } catch (cause) {
      if (!signal.aborted) {
        ctx.logger.warn(
          `ai-accounts: Codex model discovery failed for ${id}; keeping the previous model list. ${cause instanceof Error ? cause.message : ''} Open AI Accounts › Models to retry, or sign in again if the login expired.`,
        )
      }
      throw cause
    }
  }
  let adapterRegistration: AdapterRegistrationHandle | undefined
  let directoryRegistration: DirectoryRegistrationHandle | undefined
  const modelDiscoveries = new Map<string, { readonly route: DiscoveringRoute; readonly dispose: () => void }>()

  const registerKeyedDiscovery = (id: string, route: DiscoveringRoute): void => {
    const dispose = llm.registerModelDiscovery(`ai-accounts.${route.kind}.${id}`, async (request, signal) => {
      if (route.kind === CODEX_KIND) return discoverCodexModels(id, route, signal ?? new AbortController().signal)
      if (route.kind === ANTIGRAVITY_KIND) {
        const description = await describeAntigravity(route.home)
        if (!description.signedIn) throw new LlmError(description.detail, 'MISSING_CREDENTIAL')
        antigravityUpstream.remember(description.models)
        return description.models.map(entry => ({ id: entry.id, name: entry.name }))
      }
      if (route.kind === COMMANDCODE_KIND) {
        const entries = await fetchCommandCodeCatalog({
          ...CredentialModel.discoveryCatalogOptions(
            request,
            { apiBaseUrl: route.apiBaseUrl, keyEnv: ProviderRoutes.keyEnvFor(route) },
            await readCommandCodeKey(route.apiKeyEnv, resolveCredential, route.authSource),
          ),
          signal,
        })
        return entries.map(entry => ({
          id: entry.id,
          contextWindow: entry.contextWindow ?? 128_000,
          maxTokens: CommandCodeCapabilities.maxOutputTokens(entry.id),
          inputModalities: CommandCodeCapabilities.readsImages(entry.id) ? ['text', 'image'] : ['text'],
        }))
      }
      if (route.kind === MISTRAL_KIND) {
        const key = request.apiKey?.trim() || (await MistralAccountModel.readKey(route.apiKeyEnv, resolveCredential, route.authSource))
        const entries = await MistralAccountModel.fetchCatalog(key, signal)
        return entries.map(entry => ({
          id: entry.id,
          ...(entry.contextWindow !== undefined && { contextWindow: entry.contextWindow }),
          ...(entry.vision !== undefined && { inputModalities: entry.vision ? ['text', 'image'] : ['text'] }),
        }))
      }
      const modelIds = await fetchOpenCodeGoCatalog(signal)
      return modelIds.map(id => ({ id }))
    })
    modelDiscoveries.set(id, { route, dispose })
  }

  let registeredProviders: ReadonlySet<string> = new Set()
  let announcedRoutes: string | undefined
  let appliedInputs: string | undefined
  const applyRouteSnapshot = (sourceFile: AccountStoreFile): void => {
    const candidates = runtime.accountSetup?.candidates() ?? []
    const nextConfig = configFromAccountsFile(sourceFile)
    const takenProviders = new Set(
      llm
        .listProviders()
        .map(provider => provider.id)
        .filter(id => !registeredProviders.has(id)),
    )
    const { routes: nextRoutes, rejected } = ProviderRoutes.buildRoutes(nextConfig, { takenProviders })
    const enabled = [...nextRoutes].filter(([, route]) => route.enabled)
    // Every `ai-accounts/read` lands here. The snapshot is a function of these inputs alone, so a read that finds them
    // unchanged keeps the routes, pool, profiles, login reconciliation and registrations it already applied.
    const inputs = JSON.stringify([sourceFile, candidates, [...takenProviders].sort(), enabled.map(([id]) => catalogState.discovered(id) ?? null)])
    if (inputs === appliedInputs && runtime.accounts !== undefined) return
    runtime.accountLogin?.reconcile(AccountLoginHostModel.accountsFromFile({ ...sourceFile, accounts: [...sourceFile.accounts, ...candidates] }))
    for (const reason of rejected) ctx.logger.warn(`ai-accounts: skipped account ${reason}`)
    runtime.rejectedRoutes = rejected
    const providers = enabled.map(([id]) => id)
    const directoryEntries = enabled.map(([id, route]) => ({
      provider: id,
      displayName: route.displayName,
      settingsNs: `ai-accounts.${route.kind}.${id}`,
      settingsPath: [],
    }))

    // Every `ai-accounts/read` lands here, and each replace broadcasts `llm/adapters-updated`, which makes every open page
    // re-read the model catalog; announce only when the file, setup candidates or discovered models moved.
    const announced = JSON.stringify([sourceFile, candidates, enabled.map(([id]) => catalogState.discovered(id) ?? null)])
    const unchanged = announced === announcedRoutes
    announcedRoutes = announced
    // The adapter names each provider from `profiles` while the registry swaps its routes, so the new profiles must be in
    // place first: built afterwards, an account shown after start was named by its instance id until the next refresh.
    profiles = buildProfiles(nextRoutes, sourceFile)
    if (adapterRegistration === undefined) {
      if (providers.length > 0) adapterRegistration = llm.registerAdapter(providers, adapter)
    } else if (!unchanged) {
      adapterRegistration.replace(providers)
    }
    registeredProviders = new Set(providers)
    if (directoryRegistration === undefined) {
      if (directoryEntries.length > 0) directoryRegistration = llm.registerConfigurableProviders(directoryEntries)
    } else if (!unchanged) {
      directoryRegistration.replace(directoryEntries)
    }

    for (const [id, registration] of modelDiscoveries) {
      if (sameDiscoveringRoute(nextRoutes.get(id), registration.route)) continue
      registration.dispose()
      modelDiscoveries.delete(id)
    }
    catalogState.retain(({ instanceId, route }) => sameDiscoveringRoute(nextRoutes.get(instanceId), route))
    for (const instanceId of maxContextWindows.keys()) if (nextRoutes.get(instanceId)?.kind !== CODEX_KIND) maxContextWindows.delete(instanceId)
    for (const [id, route] of enabled) {
      if (!discoversModels(route) || modelDiscoveries.has(id)) continue
      registerKeyedDiscovery(id, route)
    }

    pool.replace([...nextRoutes].map(([id, route]) => ({ id, kind: route.kind, label: route.displayName, enabled: route.enabled })))
    // A settings save can lift or add the overage block at once, without waiting for the next quota sweep.
    ExtraUsageGuardModel.apply({ pool, accounts: sourceFile.accounts, usage: runtime.lastUsage, now: Date.now() })
    pool.setDistribution(nextConfig.distribution)
    config = nextConfig
    routes = nextRoutes
    vibeAcp.retainAccounts(
      new Map(
        [...nextRoutes].flatMap(([id, route]) => {
          if (!route.enabled) return []
          if (route.kind === VIBE_KIND && route.bridge === 'acp') return [[id, route.home]]
          if (route.kind === MISTRAL_KIND && MistralAccountModel.usesCliTransport(route) && route.bridge !== 'headless')
            return [[id, route.home ?? VibeAccountModel.resolveHome('')]]
          return []
        }),
      ),
    )
    profiles = buildProfiles(nextRoutes, sourceFile)
    reasoningDefaults.clear()
    for (const [id, pins] of buildReasoningDefaults()) reasoningDefaults.set(id, pins)
    runtime.accounts = { config, pool }
    appliedInputs = inputs
  }

  applyRouteSnapshot(initialFile)
  let refreshQueue: Promise<void> = Promise.resolve()
  const refreshRoutes = (): Promise<void> => {
    const next = refreshQueue.then(async () => applyRouteSnapshot(await store.readAccountFile()))
    refreshQueue = next.catch(() => {
      ctx.logger.warn('ai-accounts: provider route refresh failed')
    })
    return next
  }
  runtime.refreshRoutes = refreshRoutes
  const refreshModelCatalog = async (instanceId: string): Promise<void> => {
    const route = routes.get(instanceId)
    if (route === undefined || !route.enabled || !discoversModels(route)) return
    const settingsNs = `ai-accounts.${route.kind}.${instanceId}`
    const discoveryRequest = route.kind === COMMANDCODE_KIND ? { provider: route.kind, baseURL: route.apiBaseUrl } : { provider: route.kind }
    const models = await catalogState.refresh(instanceId, signal => llm.discoverModels(settingsNs, discoveryRequest, signal))
    // A route that changed while the fetch ran cannot claim the models it found.
    if (models === undefined || !sameDiscoveringRoute(routes.get(instanceId), route)) return
    catalogState.record({ instanceId, route, models })
    await refreshRoutes()
  }
  runtime.refreshModelCatalog = refreshModelCatalog
  // Discovered catalogs live in memory only, so without this every restart left
  // keyed accounts on their floor catalog until their model list was opened.
  for (const [instanceId, route] of routes) {
    if (!route.enabled || !discoversModels(route)) continue
    void refreshModelCatalog(instanceId).catch(() => ctx.logger.warn(`ai-accounts: startup catalog refresh failed for ${instanceId}`))
  }

  onRelease(() => {
    if (runtime.refreshRoutes === refreshRoutes) delete runtime.refreshRoutes
    if (runtime.refreshModelCatalog === refreshModelCatalog) delete runtime.refreshModelCatalog
    if (runtime.releaseRetryWait === input.routing.releaseRetryWait) delete runtime.releaseRetryWait
    for (const registration of modelDiscoveries.values()) registration.dispose()
    modelDiscoveries.clear()
  })
  const world: RoutingWorld = {
    routes: () => routes,
    offersModel: (provider, model) => modelForRoute(provider, model) !== undefined,
    modelsCompatible,
    nativeProviders: () => llm.listProviders().map(provider => provider.id),
    planBlockFor: accountId => {
      const account = store.current().accounts.find(candidate => candidate.instanceId === accountId)
      const card = runtime.lastUsage?.cards.find(candidate => candidate.instanceId === accountId)
      const now = Date.now()
      const block = ExtraUsageGuardModel.block({ usage: card?.usage, useExtraUsage: account?.useExtraUsage === true, now })
      if (!block.blocked) return { blocked: false, until: null, message: '' }
      return {
        blocked: true,
        until: ExtraUsageGuardModel.until({ block, now }),
        message: ExtraUsageGuardModel.recoveryMessage({
          displayName: routes.get(accountId)?.displayName ?? account?.displayName ?? accountId,
          block,
          formatReset: resetsAt => new Date(resetsAt).toLocaleString(),
        }),
      }
    },
    fallbackRouter,
    recovery,
    servingAccount,
    recordQuotaFailure: RequestRoutingHooks.recordQuotaFailure(quotaContinuations),
    noteFailure: entry => Effect.promise(() => quotaFailureLog.append(entry)),
    selectModel: RequestRoutingHooks.selectModel(ctx),
  }
  return { world }
}

const AccountsHostLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const host = yield* HostContext
    const accountSettings = yield* AccountSettings
    const store = yield* AccountStorePromiseService
    const pool = yield* AccountPool
    const routing = yield* RequestRouting
    const services = yield* DshxPlugin.detachedContext<never>()
    const usage = UsageSnapshotPromiseModel.facade(yield* UsageSnapshot, services)
    const usageHistory = UsageHistoryPromiseModel.facade(yield* UsageHistorySchedule, services)
    const modelCatalogs = ModelCatalogsPromiseModel.facade(yield* ModelCatalogs, services)
    const antigravity = CliProcessesPromiseModel.facade(yield* CliProcesses, services)
    const pricingService = yield* PricingCatalog
    const pricing = PricingCatalogPromiseModel.facade(pricingService, services)
    // The imperative Host reads preferences synchronously; this mirror follows every committed change.
    const live = { settings: yield* accountSettings.current }
    yield* DshxPlugin.worker(
      Stream.runForEach(accountSettings.changes, next =>
        Effect.sync(() => {
          live.settings = next
        }),
      ),
    )
    const activation = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const releases: Array<() => void> = []
        return {
          started: startAccountsHost({
            ctx: host.ctx,
            readSettings: () => live.settings,
            store,
            pool,
            routing,
            usage,
            usageHistory,
            pricing,
            modelCatalogs,
            antigravity,
            onRelease: release => releases.push(release),
          }),
          releases,
        }
      }),
      activation =>
        Effect.sync(() => {
          for (const release of activation.releases.toReversed()) release()
        }),
    )
    if (activation.started.world !== undefined) yield* routing.install(activation.started.world)
  }),
)

/** The pool starts with every saved account route, with the distribution and cooldown the accounts file names. */
const AccountPoolLive = Layer.unwrap(
  Effect.gen(function* () {
    const store = yield* AccountStore
    const config = configFromAccountsFile(yield* SubscriptionRef.get(store.snapshot))
    const accounts = [...ProviderRoutes.buildRoutes(config).routes].map(([id, route]) => ({
      id,
      kind: route.kind,
      label: route.displayName,
      enabled: route.enabled,
    }))
    return AccountPool.layer({ distribution: config.distribution, cooldownMs: config.cooldownMs, accounts })
  }),
)

export default DshxPlugin.make({
  name: 'llm-ai-accounts',
  inject: [
    'llm',
    'subprocess',
    'connection',
    'webServer',
    'storageDomain',
    'sessionController',
    'workspaceRegistry',
    'credentials',
    'agents',
    'sessionProjections',
  ],
  settings: [aiAccountsSettings],
  layer: Layer.merge(AccountsHostLive, QuotaAttention.layer.pipe(Layer.provide(HostApis.layer))).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        RequestRouting.layer,
        UsageSnapshotPromiseModel.layer,
        UsageHistoryPromiseModel.layer,
        PricingCatalog.scheduled().pipe(Layer.provideMerge(PricingCatalog.layer({ path: DEFAULT_PRICING_PATH }))),
        ModelCatalogs.layer,
        CliProcesses.hostLayer,
      ).pipe(
        Layer.provideMerge(AccountPoolLive),
        Layer.provideMerge(
          Layer.mergeAll(AccountLocks.layer, AccountSettings.layer, AccountStorePromiseService.layer.pipe(Layer.provideMerge(AccountStore.layer))),
        ),
        Layer.provideMerge(AccountsPlatformLive),
      ),
    ),
  ),
  apis: [accountsHostApi, modelFallbackHostApi, modelFastModeHostApi, servingAccountHostApi, accountLoginHostApi, accountSessionHostApi, threadAccountHostApi],
  tools: [aiAccountsTool],
})
