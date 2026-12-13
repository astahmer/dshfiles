import { recordSpans } from '@dshfiles/dshx/tracing'
import { describe, expect, it } from 'vitest'
import { AutomSearchModel } from '../src/autom.js'

const payload = {
  organic_results: [
    { link: 'https://nodejs.org/api/', title: 'Node <b>docs</b>', domain: 'nodejs.org', snippet: 'API reference &amp; guide', position: 1 },
    { link: 'https://nodejs.org/api/', title: 'Node docs duplicate', position: 2 },
    { link: 'https://example.com/second', title: 'Second', position: 3, displayed_link: 'example.com › second' },
  ],
  search_parameters: { q: 'node api', gl: 'us', hl: 'en', page: 1, engine: 'google', engines: ['google', 'brave'] },
}

const options = { apiKey: 'key-123', engines: 'auto', country: '', language: '' }

describe('plainText', () => {
  it('removes tags, decodes entities and collapses whitespace', () => {
    expect(AutomSearchModel.plainText('a <b>bold</b> &amp; <i>italic</i>\n text')).toBe('a bold & italic text')
    expect(AutomSearchModel.plainText('it&#039;s &#x27;fine&#x27;')).toBe("it's 'fine'")
  })
})

describe('toSources', () => {
  it('maps organic results, strips markup and dedupes by URL', () => {
    const sources = AutomSearchModel.toSources(AutomSearchModel.parseResponse(JSON.stringify(payload)))
    expect(sources).toEqual([
      { url: 'https://nodejs.org/api/', title: 'Node docs', snippet: 'API reference & guide' },
      { url: 'https://example.com/second', title: 'Second' },
    ])
  })

  it('refuses an unexpected shape instead of returning nothing', () => {
    expect(() => AutomSearchModel.parseResponse(JSON.stringify({ organic_results: [{ title: 'no link' }] }))).toThrow(/unexpected response shape/u)
    expect(() => AutomSearchModel.parseResponse('not json')).toThrow(/invalid JSON/u)
  })

  it('returns an empty list when Autom answers without organic results', () => {
    expect(AutomSearchModel.toSources(AutomSearchModel.parseResponse(JSON.stringify({ search_parameters: {} })))).toEqual([])
  })
})

describe('requestUrl', () => {
  it('sends engines always and gl/hl only when set, never the key', () => {
    const bare = AutomSearchModel.requestUrl('node api', { ...options, engines: '  ' })
    expect(bare.origin + bare.pathname).toBe('https://api.autom.dev/v1/search')
    expect(Object.fromEntries(bare.searchParams)).toEqual({ query: 'node api', engines: 'auto' })
    const localised = AutomSearchModel.requestUrl('x', { ...options, engines: 'brave,bing', country: 'fr', language: 'fr' })
    expect(Object.fromEntries(localised.searchParams)).toEqual({ query: 'x', engines: 'brave,bing', gl: 'fr', hl: 'fr' })
    expect(localised.toString()).not.toContain('key-123')
  })
})

describe('search', () => {
  it('calls the Autom search endpoint with the key header and maps the response', async () => {
    const calls: Array<{ url: string; headers: Headers }> = []
    const fakeFetch: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), headers: new Headers(init?.headers) })
      return new Response(JSON.stringify(payload), { status: 200 })
    }
    const result = await AutomSearchModel.search({ query: 'node api', maxResults: 2 }, { ...options, fetch: fakeFetch })
    expect(result.sources).toHaveLength(2)
    expect(result.truncated).toBe(false)
    expect(calls[0]?.url).toContain('api.autom.dev/v1/search')
    expect(calls[0]?.url).toContain('query=node+api')
    expect(calls[0]?.headers.get('x-api-key')).toBe('key-123')
  })

  it('records an autom search span with the engine order, answering engine and result count, never the query or key', async () => {
    using recorder = recordSpans()
    await AutomSearchModel.search(
      { query: 'synthetic private query' },
      { ...options, fetch: async () => new Response(JSON.stringify(payload), { status: 200 }) },
    )
    const span = recorder.span('autom search')
    expect(span.attributes).toEqual({
      'dshx.web-search-autom.engines': 'auto',
      'dshx.web-search-autom.results': 2,
      'dshx.web-search-autom.engine': 'google',
    })
    expect(JSON.stringify(span.attributes)).not.toMatch(/synthetic private query|key-123/)
  })

  it('surfaces a rejected key with guidance', async () => {
    const fakeFetch: typeof fetch = async () => new Response(JSON.stringify({ error: 'Invalid API key' }), { status: 401 })
    await expect(AutomSearchModel.search({ query: 'x' }, { ...options, fetch: fakeFetch })).rejects.toMatchObject({
      code: 'WEB_PROVIDER_ERROR',
      message: expect.stringContaining('key was rejected'),
    })
  })

  it('names exhausted credits on a 402', async () => {
    const fakeFetch: typeof fetch = async () => new Response(JSON.stringify({ error: 'Payment required' }), { status: 402 })
    await expect(AutomSearchModel.search({ query: 'x' }, { ...options, fetch: fakeFetch })).rejects.toMatchObject({
      code: 'WEB_PROVIDER_ERROR',
      message: expect.stringContaining('out of credits'),
    })
  })

  it('fails when every engine misses (404) or Autom returns no results', async () => {
    const notFound: typeof fetch = async () => new Response(JSON.stringify({ error: 'Not Found' }), { status: 404 })
    await expect(AutomSearchModel.search({ query: 'x' }, { ...options, fetch: notFound })).rejects.toMatchObject({
      code: 'WEB_PROVIDER_ERROR',
      message: expect.stringContaining('no results on any engine'),
    })
    const empty: typeof fetch = async () => new Response(JSON.stringify({ organic_results: [] }), { status: 200 })
    await expect(AutomSearchModel.search({ query: 'x' }, { ...options, fetch: empty })).rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
  })

  it('reports a caller abort as WEB_ABORTED', async () => {
    const controller = new AbortController()
    const fakeFetch: typeof fetch = async () => {
      controller.abort()
      throw new Error('aborted')
    }
    await expect(AutomSearchModel.search({ query: 'x' }, { ...options, fetch: fakeFetch }, controller.signal)).rejects.toMatchObject({ code: 'WEB_ABORTED' })
  })
})
