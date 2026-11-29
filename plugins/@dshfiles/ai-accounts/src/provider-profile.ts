import type { GenerateOptions, LlmDiscoveredModel, LlmImageRequestPricing, LlmResolvedModelInfo, PreparedAdapterCall, StreamChunk } from '@deepseek-ai/dsh-llm'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import type { FastModeService } from './codex-fast-mode.js'
import type { CodexPartialAnswers } from './codex-partial-answer.js'
import { cacheRetentionFor, type CacheRetention } from './cache-retention.js'
import type { DeclaredRetryAfter } from './provider-retry-after.js'
import { AccountsRules } from './api.js'
import type { openaiCodexProvider } from '@earendil-works/pi-ai/providers/openai-codex'
import type { opencodeGoProvider } from '@earendil-works/pi-ai/providers/opencode-go'
import type { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic'
import type { githubCopilotProvider } from '@earendil-works/pi-ai/providers/github-copilot'
import type { createCommandCodeProvider } from './commandcode-provider.js'
import type { createMistralProvider } from './mistral-provider.js'
import type { createAntigravityProvider } from './antigravity-provider.js'
import type { createVibeProvider } from './vibe-provider.js'

/** DeepSeek's documented default effort when thinking is on and the request names none. */
const DEEPSEEK_DEFAULT_EFFORT = 'high'

type ThinkingCatalogModel = {
  readonly api: string
  readonly compat?: { readonly thinkingFormat?: string } | undefined
  readonly thinkingLevelMap?: Readonly<Record<string, string | null | undefined>> | undefined
}

/** Models offered `off` below; only they gain a default, so a model that already stopped thinking without one keeps doing so. */
const thinkingOffOffered = new WeakSet<object>()

/**
 * OpenCode Go forwards DeepSeek's `thinking: {type: 'disabled'}` (verified against the live route on 2026-10-13), but
 * pi-ai's catalog marks `off` unsupported there, so nothing could ask DeepSeek V4.1 not to think. Dropping the `null`
 * offers `off`. pi-ai then sends `disabled` for every request without an effort, so {@link EffortPinnedAdapter} gives
 * those requests DeepSeek's documented default to keep thinking exactly as before.
 */
const offerThinkingOff = <Model extends ThinkingCatalogModel>(model: Model): Model => {
  if (model.api !== 'openai-completions' || model.compat?.thinkingFormat !== 'deepseek' || model.thinkingLevelMap?.off !== null) return model
  const { off: _unsupported, ...levels } = model.thinkingLevelMap
  const offered = { ...model, thinkingLevelMap: levels }
  thinkingOffOffered.add(offered)
  return offered
}

/**
 * pi-ai's own default. High/max-effort Codex models can reason silently for
 * minutes before the first answer token, so this route keeps the long bound.
 */
const SILENT_REASONING_STREAM_IDLE_TIMEOUT_MS = 300_000
/**
 * OpenCode Go answers quickly when the upstream is healthy: first-token p90 on
 * this route is ~11s. A 2-minute silence was treated as a dead route, but the
 * 2026-11-05..07 stalls showed the shared upstream going quiet for longer while
 * the turn was still alive, so the bound now matches pi-ai's own: a route that
 * stays silent this long has failed either way, and the retry policy still fails
 * the turn over instead of hanging forever.
 */
const OPENCODE_GO_STREAM_IDLE_TIMEOUT_MS = 300_000

const streamIdleTimeoutMsFor = (upstreamId: string): number =>
  upstreamId === 'opencode-go' ? OPENCODE_GO_STREAM_IDLE_TIMEOUT_MS : SILENT_REASONING_STREAM_IDLE_TIMEOUT_MS

/**
 * Images one request may retain on a route, and how many of the oldest occurrences
 * drop per overflow. The adapter refuses to dispatch above this budget and reports
 * `IMAGE_OFFLOAD_REQUIRED`, which `dsh-compaction-image-offload` answers by replacing
 * the oldest images with text and retrying. A budget above the provider's own ceiling
 * never fires: the provider rejects the request instead and the turn ends with an
 * unrecoverable `INVALID_REQUEST`.
 */
type ImageRequestBudget = {
  /** Retained image occurrences one request may carry. */
  readonly maxImages: number
  /** Oldest occurrences offloaded per overflow; never above `maxImages`. */
  readonly offloadQuantum: number
}

/**
 * Mistral answers code 3051 (`Total number of images exceeds the maximum allowed of 20`)
 * at the 21st image of one request, so a shared 50-image budget silently traded a
 * recoverable offload for a failed turn.
 */
const MISTRAL_IMAGE_BUDGET: ImageRequestBudget = { maxImages: 20, offloadQuantum: 5 }

/** No published ceiling under 50 on the OpenAI-compatible routes (Anthropic allows 100). */
const DEFAULT_IMAGE_BUDGET: ImageRequestBudget = { maxImages: 50, offloadQuantum: 10 }

const imageBudgetFor = (upstreamId: string): ImageRequestBudget => (upstreamId === 'mistral' ? MISTRAL_IMAGE_BUDGET : DEFAULT_IMAGE_BUDGET)

const profilePins = new WeakMap<ResolvedPiAiProviderProfile, Readonly<Record<string, string>>>()
const nativeModels = new WeakMap<ResolvedPiAiProviderProfile, ReadonlySet<string>>()

/** Match the installed adapter's supported-thinking-level rule before publishing or applying a pin. */
const supportsEffort = (
  model: { readonly reasoning: boolean; readonly thinkingLevelMap?: Readonly<Record<string, string | null | undefined>> | undefined },
  effort: string,
): boolean => {
  if (!model.reasoning) return false
  if (!['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) return false
  const mapped = model.thinkingLevelMap?.[effort]
  return mapped !== null && ((effort !== 'xhigh' && effort !== 'max') || mapped !== undefined)
}

export class ProviderProfileModel {
  static nativeModelIdsForProfile = (profile: ResolvedPiAiProviderProfile): ReadonlySet<string> => nativeModels.get(profile) ?? new Set()
  static reasoningDefaultsForProfile = (profile: ResolvedPiAiProviderProfile): Readonly<Record<string, string>> => profilePins.get(profile) ?? {}

  /** The window a model runs with: the account's override when set, never above the provider's disclosed maximum. */
  static effectiveContextWindow = (input: { readonly base: number; readonly override?: number | undefined; readonly max?: number | undefined }): number => {
    if (input.override === undefined || !Number.isInteger(input.override) || input.override <= 0) return input.base
    return input.max === undefined ? input.override : Math.min(input.override, input.max)
  }

  static buildProfile = (params: {
    readonly defaultReasoningEffort?: string | null | undefined
    /** Per-model default effort ids this account pins. */
    readonly reasoningDefaults?: Readonly<Record<string, string>> | undefined
    /** Ids this account never offers. */
    readonly hiddenModelIds?: readonly string[]
    /** Ids offered ahead of the rest. */
    readonly favoriteModelIds?: readonly string[]
    /** Explicit ordering; unlisted ids keep provider order after these. */
    readonly modelOrder?: readonly string[]
    readonly upstream:
      | ReturnType<typeof openaiCodexProvider>
      | ReturnType<typeof opencodeGoProvider>
      | ReturnType<typeof anthropicProvider>
      | ReturnType<typeof githubCopilotProvider>
      | ReturnType<typeof createCommandCodeProvider>
      | ReturnType<typeof createMistralProvider>
      | ReturnType<typeof createAntigravityProvider>
      | ReturnType<typeof createVibeProvider>
    readonly provider: string
    readonly displayName: string
    readonly additionalModelIds: readonly string[]
    /** Models the provider catalog reported for this account, with the context window and input it disclosed. */
    readonly discoveredModels?: readonly LlmDiscoveredModel[]
    /**
     * The discovered context window replaces the static catalog's for a model both list. Set for Codex, whose backend
     * is the authority over pi-ai's catalog; other providers keep their static limits.
     */
    readonly discoveryRefinesCatalog?: boolean
    /** Per-model context windows this account asks for, clamped to `maxContextWindows` when the provider disclosed one. */
    readonly contextWindowOverrides?: Readonly<Record<string, number>> | undefined
    /** The largest window the provider accepts per model id, when it said so. */
    readonly maxContextWindows?: ReadonlyMap<string, number>
    /** Sees every HTTP response this account's provider receives, e.g. to read a declared Retry-After. */
    readonly onResponse?: (response: { readonly status: number; readonly headers: Readonly<Record<string, string>> }) => void
    readonly cacheRetention?: () => Readonly<Record<string, CacheRetention>>
  }): ResolvedPiAiProviderProfile => {
    const hidden = new Set(params.hiddenModelIds ?? [])
    const favorites = new Set(params.favoriteModelIds ?? [])
    const order = params.modelOrder ?? []
    const rank = (id: string): number => {
      const listed = order.indexOf(id)
      if (listed >= 0) return listed
      // Unlisted models follow the explicit ones, favorites first among them, then
      // the provider's own order, so adding a model never reshuffles the rest.
      return order.length + (favorites.has(id) ? 0 : 1)
    }
    const upstreamModels = params.upstream.getModels()
    const offersThinkingOff = params.upstream.id === 'opencode-go'
    const models = upstreamModels.map(model => {
      const named = { ...model, provider: params.provider, name: AccountsRules.accountModelName(params.provider, model.name) }
      return offersThinkingOff ? offerThinkingOff(named) : named
    })
    const discovered = new Map((params.discoveredModels ?? []).map(model => [model.id, model]))
    for (const id of new Set([...params.additionalModelIds, ...discovered.keys()])) {
      if (models.some(model => model.id === id)) continue
      // Command Code knows each model's own efforts and modalities; a neighbour's would be wrong.
      const described = 'describeModel' in params.upstream ? params.upstream.describeModel(id, discovered.get(id)) : undefined
      if (described !== undefined) {
        models.push({ ...described, provider: params.provider, name: AccountsRules.accountModelName(params.provider, described.name) })
        continue
      }
      const api = id.startsWith('anthropic/') || id.startsWith('claude-') ? 'anthropic-messages' : 'openai-completions'
      const gptFamily = /^gpt-\d+(?:\.\d+)?(.*)$/u.exec(id)?.[1]
      const familyTemplate =
        gptFamily === undefined ? undefined : upstreamModels.findLast(model => /^gpt-\d+(?:\.\d+)?(.*)$/u.exec(model.id)?.[1] === gptFamily)
      const template =
        familyTemplate ??
        (id.startsWith('gpt-') ? upstreamModels.find(model => model.id.startsWith('gpt-')) : undefined) ??
        upstreamModels.find(model => model.api === api) ??
        upstreamModels[0]
      if (template === undefined) continue
      // Codex Spark reads text only. pi-ai 1.5 dropped the last Spark from its catalog, so a custom Spark id has no
      // family template left and would otherwise copy a GPT model that reads images.
      const found = discovered.get(id)
      const reported = found?.inputModalities?.filter(modality => modality === 'text' || modality === 'image')
      const input =
        reported !== undefined && reported.includes('text')
          ? reported
          : familyTemplate === undefined && gptFamily?.endsWith('-codex-spark') === true
            ? ['text' as const]
            : template.input
      models.push({
        ...template,
        id,
        input,
        // A discovered model keeps the limits its provider reported, not its template's.
        ...(found?.contextWindow !== undefined && found.contextWindow > 0 && { contextWindow: found.contextWindow }),
        ...(found?.maxTokens !== undefined && found.maxTokens > 0 && { maxTokens: found.maxTokens }),
        provider: params.provider,
        name: AccountsRules.accountModelName(params.provider, id),
      })
    }
    const sized = models.map(model => {
      const reported = params.discoveryRefinesCatalog === true ? discovered.get(model.id)?.contextWindow : undefined
      const contextWindow = ProviderProfileModel.effectiveContextWindow({
        base: reported !== undefined && reported > 0 ? reported : model.contextWindow,
        override: params.contextWindowOverrides?.[model.id],
        max: params.maxContextWindows?.get(model.id),
      })
      return contextWindow === model.contextWindow ? model : { ...model, contextWindow }
    })
    const offeredModels = sized.filter(model => !hidden.has(model.id)).sort((left, right) => rank(left.id) - rank(right.id))
    // A pinned effort is offered as an override on the model it belongs to, which
    // is the seam the adapter materializes a default through: an explicit caller
    // choice still wins, and an unpinned model keeps the provider's own default.
    const pins = Object.fromEntries(
      offeredModels.flatMap(model => {
        const override = params.reasoningDefaults?.[model.id]
        const effort = override !== undefined && supportsEffort(model, override) ? override : params.defaultReasoningEffort
        return effort != null && supportsEffort(model, effort) ? [[model.id, effort]] : []
      }),
    )
    const modelOverrides = Object.fromEntries(
      offeredModels.flatMap(model => {
        const effort = pins[model.id]
        const levels: Readonly<Record<string, string | null | undefined>> | undefined = model.thinkingLevelMap
        return effort === undefined ? [] : [[model.id, { reasoningEfforts: { [effort]: levels?.[effort] ?? effort } }]]
      }),
    )

    const imageBudget = imageBudgetFor(params.upstream.id)
    const profile: ResolvedPiAiProviderProfile = {
      provider: params.provider,
      displayName: params.displayName,
      ...(Object.keys(modelOverrides).length !== 0 && { modelOverrides }),
      transport: 'sse',
      streamIdleTimeoutMs: streamIdleTimeoutMsFor(params.upstream.id),
      maxRequestImageBytes: 20_971_520,
      requestImagePixelBudget: 4_194_304,
      requestImageMaxBytes: 1_048_576,
      maxRequestImages: imageBudget.maxImages,
      imageOffloadCountQuantum: imageBudget.offloadQuantum,
      modelErrors: new Map(),
      configuredMaxTokens: new Map(),
      retryPolicy: {
        mode: 'normal',
        maxRetries: 2,
        // EMPTY_RESPONSE: a stop with no answer is a failed attempt, never a finished turn.
        retryableCodes: ['RATE_LIMIT', 'OVERLOADED', 'TRANSPORT', 'TIMEOUT', 'EMPTY_RESPONSE'],
        initialDelayMs: 1_000,
        maxDelayMs: 30_000,
        jitterRatio: 0.2,
      },
      piProvider: observedProvider(
        {
          ...params.upstream,
          id: params.provider,
          name: params.displayName,
          getModels: () => offeredModels,
        },
        params.onResponse,
        params.cacheRetention,
      ),
    }
    profilePins.set(profile, pins)
    nativeModels.set(profile, new Set(upstreamModels.map(model => model.id)))
    return profile
  }
}

/** Apply the account's pin, else the model's own thinking default, to one request whose caller did not choose an effort. */
const pinnedCall = (
  options: GenerateOptions,
  pins: ReadonlyMap<string, Readonly<Record<string, string>>>,
  defaultEffort: (provider: string, model: string) => string | undefined,
): GenerateOptions => {
  if (options.reasoningEffort !== undefined) return options
  const effort = pins.get(options.provider)?.[options.model] ?? defaultEffort(options.provider, options.model)
  if (effort === undefined) return options
  return { ...options, reasoningEffort: ReasoningEffortId(effort) }
}

/**
 * Envoy in front of the ChatGPT backend answers 507 with this text when its own
 * upstream reset and the body was too large for Envoy to replay. The model never
 * saw the request, so a fresh one is safe, but the text carries no status that
 * dsh-llm-pi-ai recognizes: it lands as `PI_AI_ERROR`, which no retry policy
 * lists, and one transient reset ends a long turn.
 */
const UPSTREAM_REPLAY_OVERFLOW = /exceeded request buffer limit while retrying upstream/i

type PiProvider = NonNullable<ResolvedPiAiProviderProfile['piProvider']>

/**
 * The provider's HTTP responses, rejected ones included, seen through its `fetch` on the simple stream the adapter
 * calls; pi-ai's own `onResponse` only fires for accepted responses.
 */
const observedProvider = (
  provider: PiProvider,
  onResponse: ((response: { readonly status: number; readonly headers: Readonly<Record<string, string>> }) => void) | undefined,
  cacheRetention: (() => Readonly<Record<string, CacheRetention>>) | undefined,
): PiProvider => {
  if (onResponse === undefined && cacheRetention === undefined) return provider
  return {
    ...provider,
    streamSimple: (model, context, options) => {
      const retention = cacheRetentionFor({ provider: provider.id, model: model.id, settings: cacheRetention?.() ?? {} })
      const base = {
        ...options,
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
          const response = await (options?.fetch ?? globalThis.fetch)(input, init)
          onResponse?.({ status: response.status, headers: Object.fromEntries(response.headers.entries()) })
          return response
        },
      }
      return provider.streamSimple(model, context, retention === undefined ? base : { ...base, cacheRetention: retention })
    },
  }
}

async function* retryableUpstreamReplayOverflow(chunks: AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk> {
  for await (const chunk of chunks) {
    if (chunk.type === 'finish' && chunk.reason.kind === 'error' && UPSTREAM_REPLAY_OVERFLOW.test(chunk.reason.failure.message)) {
      yield { ...chunk, reason: { ...chunk.reason, failure: { ...chunk.reason.failure, code: 'TRANSPORT' } } }
      continue
    }
    yield chunk
  }
}

/**
 * Keeps account-specific model defaults visible to the catalog and applies
 * them only when a completed request does not already carry an explicit effort.
 */
export class EffortPinnedAdapter extends PiAiAdapter {
  private readonly reasoningDefaults: ReadonlyMap<string, Readonly<Record<string, string>>>
  private readonly fastMode: FastModeService
  private readonly profilesFor: ConstructorParameters<typeof PiAiAdapter>[0]['profiles']
  private readonly routeFor: (options: GenerateOptions) => string
  private readonly pricingFor: ((provider: string, model: string) => LlmImageRequestPricing | undefined) | undefined
  private readonly declaredRetryAfter: DeclaredRetryAfter | undefined
  private readonly codexPartialAnswers: CodexPartialAnswers | undefined

  constructor(
    config: ConstructorParameters<typeof PiAiAdapter>[0],
    deps: {
      reasoningDefaults: ReadonlyMap<string, Readonly<Record<string, string>>>
      fastMode: FastModeService
      codexPartialAnswers?: CodexPartialAnswers
      /**
       * The account that serves this request on the wire. A fail-over swaps the
       * route here only, like Luna Reserve swaps the model, so the picker, the
       * request header and the transcript keep the route the user chose.
       */
      routeFor?: (options: GenerateOptions) => string
      /** Route-owned visual-token pricing; routes without one keep the neutral estimate. */
      imageRequestPricing?: (provider: string, model: string) => LlmImageRequestPricing | undefined
      /** The Retry-After each route's provider declared, put back on its failed attempts. */
      declaredRetryAfter?: DeclaredRetryAfter
    },
  ) {
    super(config)
    this.profilesFor = config.profiles
    this.reasoningDefaults = deps.reasoningDefaults
    this.fastMode = deps.fastMode
    this.routeFor = deps.routeFor ?? (options => options.provider)
    this.pricingFor = deps.imageRequestPricing
    this.declaredRetryAfter = deps.declaredRetryAfter
    this.codexPartialAnswers = deps.codexPartialAnswers
  }

  override imageRequestPricing(provider: string, model: string): LlmImageRequestPricing | undefined {
    return this.pricingFor?.(provider, model) ?? super.imageRequestPricing(provider, model)
  }

  private readonly thinkingDefault = (provider: string, model: string): string | undefined => {
    const catalogModel = this.profilesFor()
      .get(provider)
      ?.piProvider?.getModels()
      .find(candidate => candidate.id === model)
    return catalogModel !== undefined && thinkingOffOffered.has(catalogModel) ? DEEPSEEK_DEFAULT_EFFORT : undefined
  }

  private withModelDefault(model: LlmResolvedModelInfo): LlmResolvedModelInfo {
    const defaultEffort = this.reasoningDefaults.get(model.provider)?.[model.id] ?? this.thinkingDefault(model.provider, model.id)
    if (defaultEffort === undefined || model.reasoning === undefined || !model.reasoning.efforts.some(effort => effort.id === defaultEffort)) return model
    return {
      ...model,
      reasoning: { ...model.reasoning, defaultEffort: ReasoningEffortId(defaultEffort) },
    }
  }

  override async resolveModel(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    return this.withModelDefault(await super.resolveModel(provider, model, signal))
  }

  private wireCall(options: GenerateOptions): GenerateOptions {
    const provider = this.routeFor(options)
    return pinnedCall(provider === options.provider ? options : { ...options, provider }, this.reasoningDefaults, this.thinkingDefault)
  }

  private withFastMode(options: GenerateOptions, wireOptions: GenerateOptions, stream: AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk> {
    return this.fastMode.withRequest(
      {
        sessionId: options.sessionId,
        selectedProvider: options.provider,
        wireProvider: wireOptions.provider,
        model: wireOptions.model,
      },
      stream,
    )
  }

  private withDeclaredRetryAfter(wireOptions: GenerateOptions, stream: AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk> {
    if (this.declaredRetryAfter === undefined) return stream
    this.declaredRetryAfter.forget(wireOptions.provider)
    return this.declaredRetryAfter.attach(wireOptions.provider, stream)
  }

  private observeStream(options: GenerateOptions, wireOptions: GenerateOptions, chunks: AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk> {
    const stream = this.withFastMode(options, wireOptions, this.withDeclaredRetryAfter(wireOptions, retryableUpstreamReplayOverflow(chunks)))
    return this.codexPartialAnswers?.wrapStream(options.signal, stream) ?? stream
  }

  override stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const wireOptions = this.wireCall(options)
    return this.observeStream(options, wireOptions, super.stream(wireOptions))
  }

  override prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    return super.prepareCall(provider, model, signal).then(call => ({
      ...call,
      model: this.withModelDefault(call.model),
      stream: (options: GenerateOptions) => {
        const wireOptions = this.wireCall(options)
        return this.observeStream(options, wireOptions, call.stream(wireOptions))
      },
    }))
  }
}
