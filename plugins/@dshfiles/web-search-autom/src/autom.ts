import { WebError, type WebSearchRequest, type WebSearchResult, type WebSearchSource } from '@deepseek-ai/dsh-web'
import { decodeJson, jsonValueSchema, type JsonValue } from '@dshfiles/dshx/json'
import { Result, Schema } from 'effect'
import { pluginAttributes, withSpan } from '@dshfiles/dshx/tracing'

const AUTOM_SEARCH_ENDPOINT = 'https://api.autom.dev/v1/search'
/** Autom walks several engines in one call when the first misses, so it gets more room than a single-engine API. */
const SEARCH_TIMEOUT_MS = 30_000
const MAX_SNIPPET_CHARS = 1_200

const automResultSchema = Schema.Struct({
  link: Schema.String.check(Schema.isMinLength(1)),
  title: Schema.optionalKey(Schema.String),
  snippet: Schema.optionalKey(Schema.String),
})

const automResponseSchema = Schema.Struct({
  organic_results: Schema.optionalKey(Schema.Array(automResultSchema)),
  search_parameters: Schema.optionalKey(
    Schema.Struct({
      engine: Schema.optionalKey(Schema.String),
    }),
  ),
})

type AutomResponse = typeof automResponseSchema.Type

interface MutableSource {
  url: string
  title?: string
  snippet?: string
}

export interface AutomSearchOptions {
  readonly apiKey: string
  /** `auto`, or a comma-separated engine order. */
  readonly engines: string
  /** Empty omits `gl`, so Autom uses its default. */
  readonly country: string
  /** Empty omits `hl`, so Autom uses its default. */
  readonly language: string
  readonly fetch?: typeof fetch
}

/** Autom's `/v1/search` adapter for `ctx.web`: request, response mapping and the error codes the seam expects. */
export class AutomSearchModel {
  static readonly endpoint = AUTOM_SEARCH_ENDPOINT

  /** Snippets come from whichever engine answered; drop any highlighting markup and entities so the seam gets plain text. */
  static plainText(text: string): string {
    return text
      .replace(/<[^>]*>/gu, '')
      .replace(/&quot;/gu, '"')
      .replace(/&#x27;|&#39;/gu, "'")
      .replace(/&#(\d+);/gu, (_match, code: string) => String.fromCodePoint(Number(code)))
      .replace(/&amp;/gu, '&')
      .replace(/&lt;/gu, '<')
      .replace(/&gt;/gu, '>')
      .replace(/\s+/gu, ' ')
      .trim()
      .slice(0, MAX_SNIPPET_CHARS)
  }

  /** The I/O boundary: decode the wire text once, naming its shape for every later step. */
  static parseResponse(text: string): AutomResponse {
    let payload: JsonValue
    try {
      payload = decodeJson(jsonValueSchema, text)
    } catch (cause) {
      throw new WebError('Autom search returned invalid JSON.', 'WEB_PROVIDER_ERROR', { cause })
    }
    const parsed = Schema.decodeUnknownResult(automResponseSchema)(payload)
    if (Result.isFailure(parsed)) throw new WebError('Autom search returned an unexpected response shape.', 'WEB_PROVIDER_ERROR')
    return parsed.success
  }

  /** Map a parsed Autom payload onto citeable sources, in rank order, deduplicated by URL. */
  static toSources(parsed: AutomResponse): readonly WebSearchSource[] {
    const seen = new Set<string>()
    const sources: WebSearchSource[] = []
    for (const result of parsed.organic_results ?? []) {
      if (seen.has(result.link)) continue
      seen.add(result.link)
      const source: MutableSource = { url: result.link }
      if (result.title !== undefined) source.title = AutomSearchModel.plainText(result.title)
      if (result.snippet !== undefined) source.snippet = AutomSearchModel.plainText(result.snippet)
      sources.push(source)
    }
    return sources
  }

  /** The request URL: `engines` always, `gl`/`hl` only when set. The key travels in a header, never in the URL. */
  static requestUrl(query: string, options: AutomSearchOptions): URL {
    const url = new URL(AUTOM_SEARCH_ENDPOINT)
    url.searchParams.set('query', query)
    const engines = options.engines.trim()
    url.searchParams.set('engines', engines === '' ? 'auto' : engines)
    if (options.country.trim() !== '') url.searchParams.set('gl', options.country.trim())
    if (options.language.trim() !== '') url.searchParams.set('hl', options.language.trim())
    return url
  }

  /** One Autom search call; Autom always returns page 1 and the seam enforces `maxResults` on the way back. */
  static search(request: WebSearchRequest, options: AutomSearchOptions, signal?: AbortSignal): Promise<WebSearchResult> {
    return withSpan(
      'autom search',
      {
        kind: 'client',
        attributes: pluginAttributes({ plugin: 'web-search-autom', attributes: { engines: options.engines.trim() === '' ? 'auto' : options.engines.trim() } }),
      },
      async span => {
        const { result, engine } = await AutomSearchModel.searchUntraced(request, options, signal)
        span.setAttribute('dshx.web-search-autom.results', result.sources.length)
        if (engine !== undefined) span.setAttribute('dshx.web-search-autom.engine', engine)
        return result
      },
    )
  }

  private static async searchUntraced(
    request: WebSearchRequest,
    options: AutomSearchOptions,
    signal?: AbortSignal,
  ): Promise<{ readonly result: WebSearchResult; readonly engine: string | undefined }> {
    const url = AutomSearchModel.requestUrl(request.query, options)
    const timeout = AbortSignal.timeout(SEARCH_TIMEOUT_MS)
    let response: Response
    try {
      response = await (options.fetch ?? fetch)(url, {
        headers: { accept: 'application/json', 'x-api-key': options.apiKey },
        signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
      })
    } catch (cause) {
      if (signal?.aborted === true) throw new WebError('Autom search aborted.', 'WEB_ABORTED', { cause })
      throw new WebError(`Autom search request failed: ${cause instanceof Error ? cause.message : String(cause)}`, 'WEB_PROVIDER_ERROR', { cause })
    }
    if (response.status === 404)
      throw new WebError('Autom search found no results on any engine; rephrase the query or widen the engine list.', 'WEB_PROVIDER_ERROR')
    if (!response.ok) {
      const body = await response.text().catch(() => '')
      const detail = body.trim().slice(0, 200)
      throw new WebError(
        `Autom search returned HTTP ${String(response.status)}${detail === '' ? '' : `: ${detail}`}${AutomSearchModel.statusHint(response.status)}`,
        'WEB_PROVIDER_ERROR',
      )
    }
    const parsed = AutomSearchModel.parseResponse(await response.text())
    const sources = AutomSearchModel.toSources(parsed)
    if (sources.length === 0) throw new WebError('Autom search returned no results.', 'WEB_PROVIDER_ERROR')
    return { result: { sources, truncated: false }, engine: parsed.search_parameters?.engine }
  }

  /** What the user can do next for each documented Autom failure. */
  static statusHint(status: number): string {
    switch (status) {
      case 400:
        return ' Check the engine list and the country and language codes in Autom search settings.'
      case 401:
        return ' The Autom API key was rejected or a rate limit was reached; check the Secret Catalog alias, or wait if the message names a plan rate limit.'
      case 402:
        return ' The Autom account is out of credits; add credits in the Autom dashboard or switch the web search provider.'
      case 403:
        return ' Autom refused this key or IP; check the account status and the Secret Catalog alias.'
      case 500:
      case 503:
        return ' Autom is temporarily unavailable; retry shortly or switch the web search provider.'
      default:
        return ''
    }
  }
}
