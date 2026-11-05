import { randomUUID } from 'node:crypto'
import { Option, Schema } from 'effect'
import { EVENTS_EXTENSION, LEGACY_PROTOCOL_VERSION, MODERN_PROTOCOL_VERSION } from './protocol.js'

/**
 * A minimal MCP client for the Events methods over Streamable HTTP. It speaks both eras ChatGPT accepts: MCP 2.0
 * (`server/discover`, stateless requests carrying `_meta`) and the `initialize` era (session header). The pinned
 * `@modelcontextprotocol/sdk` 1.x only knows the second and drops unknown capabilities, so this stays a small client:
 * request/response for `events/list|subscribe|unsubscribe`, and one long-lived SSE response per `events/stream`.
 */

const MAX_RESPONSE_BYTES = 1024 * 1024
/** One SSE frame on a push stream; an event payload is capped like a webhook body (256 KiB) plus framing. */
const MAX_STREAM_FRAME_BYTES = 300 * 1024
const REQUEST_TIMEOUT_MS = 15_000
const CLIENT_INFO = { name: 'dsh-mcp-events', version: '0.1.0' }

export type McpErrorKind = 'transport' | 'http' | 'rpc' | 'protocol' | 'unsupported'

/** A failed Events request; `code` is the JSON-RPC error code when the server answered with one. */
export class McpWireError extends Error {
  readonly kind: McpErrorKind
  readonly status: number | undefined
  readonly code: number | undefined
  readonly data: unknown
  constructor(input: { kind: McpErrorKind; message: string; status?: number | undefined; code?: number | undefined; data?: unknown; cause?: unknown }) {
    super(input.message, input.cause === undefined ? undefined : { cause: input.cause })
    this.name = 'McpWireError'
    this.kind = input.kind
    this.status = input.status
    this.code = input.code
    this.data = input.data
  }
}

export interface McpServerTarget {
  readonly url: string
  /** Extra request headers, such as Authorization; values never leave this module. */
  readonly headers: Readonly<Record<string, string>>
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>

/** Encode a header value MCP routing headers may carry; non-ASCII names go base64, per the Streamable HTTP rules. */
export const nameHeader = (name: string): string =>
  name.length > 0 && name.trim() === name && /^[\x20-\x7e]+$/.test(name) && !(name.startsWith('=?base64?') && name.endsWith('?='))
    ? name
    : `=?base64?${Buffer.from(name).toString('base64')}?=`

const readLimited = async (response: Response): Promise<string> => {
  const reader = response.body?.getReader()
  if (reader === undefined) return ''
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel()
      throw new McpWireError({ kind: 'protocol', message: `The MCP server answered with more than ${String(MAX_RESPONSE_BYTES)} bytes.` })
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

type JsonObject = Readonly<Record<string, Schema.Json>>

const jsonObject = Schema.Record(Schema.String, Schema.Json)
const rpcMessageSchema = Schema.Struct({
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number, Schema.Null])),
  result: Schema.optional(jsonObject),
  error: Schema.optional(Schema.Struct({ code: Schema.optional(Schema.Number), message: Schema.optional(Schema.String), data: Schema.optional(Schema.Json) })),
})
type RpcMessage = typeof rpcMessageSchema.Type
const decodeRpcMessage = Schema.decodeUnknownOption(rpcMessageSchema)

const capabilitiesSchema = Schema.Struct({ events: Schema.optional(jsonObject), extensions: Schema.optional(Schema.Record(Schema.String, Schema.Json)) })
const discoverSchema = Schema.Struct({ supportedVersions: Schema.optional(Schema.Array(Schema.String)), capabilities: Schema.optional(capabilitiesSchema) })
const initializeSchema = Schema.Struct({ protocolVersion: Schema.optional(Schema.String), capabilities: Schema.optional(capabilitiesSchema) })
const metaSchema = Schema.Struct({ _meta: Schema.optional(jsonObject) })
const decodeDiscover = Schema.decodeUnknownOption(discoverSchema)
const decodeInitialize = Schema.decodeUnknownOption(initializeSchema)
const decodeMeta = Schema.decodeUnknownOption(metaSchema)

const parseJsonText = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

/** Every JSON-RPC message in a JSON body (single or batch) or an SSE stream. */
const messagesOf = (contentType: string, text: string): ReadonlyArray<RpcMessage> => {
  const values: Schema.Json[] = []
  if (contentType.includes('text/event-stream')) {
    for (const block of text.split(/\r?\n\r?\n/)) {
      const data = block
        .split(/\r?\n/)
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trimStart())
        .join('\n')
      // A keep-alive or non-JSON frame is skipped.
      if (data !== '') values.push(...Option.toArray(parseJsonText(data)))
    }
  } else if (text.trim() !== '') {
    const parsed = parseJsonText(text)
    if (Option.isNone(parsed)) throw new McpWireError({ kind: 'protocol', message: 'The MCP server answered with a body that is not JSON.' })
    values.push(...(Array.isArray(parsed.value) ? parsed.value : [parsed.value]))
  }
  return values.flatMap(value => Option.toArray(decodeRpcMessage(value)))
}

const supportsEvents = (capabilities: typeof capabilitiesSchema.Type | undefined): boolean =>
  capabilities !== undefined && (capabilities.events !== undefined || capabilities.extensions?.[EVENTS_EXTENSION] !== undefined)

const MODERN_META = {
  'io.modelcontextprotocol/protocolVersion': MODERN_PROTOCOL_VERSION,
  'io.modelcontextprotocol/clientInfo': CLIENT_INFO,
  'io.modelcontextprotocol/clientCapabilities': { extensions: { [EVENTS_EXTENSION]: {} } },
} satisfies JsonObject

const streamMessageSchema = Schema.Struct({
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number, Schema.Null])),
  method: Schema.optional(Schema.String),
  params: Schema.optional(jsonObject),
  result: Schema.optional(jsonObject),
  error: Schema.optional(Schema.Struct({ code: Schema.optional(Schema.Number), message: Schema.optional(Schema.String), data: Schema.optional(Schema.Json) })),
})
const decodeStreamMessage = Schema.decodeUnknownOption(streamMessageSchema)

/** What a push stream carries: its notifications, then (maybe) the server's final frame. */
export type StreamFrame = { readonly kind: 'notification'; readonly method: string; readonly params: JsonObject } | { readonly kind: 'end' }

/** Split complete SSE blocks off `buffer`; returns the `data` payload of each and the unfinished rest. */
const takeSseBlocks = (buffer: string) => {
  const blocks = buffer.split(/\r?\n\r?\n/)
  const rest = blocks.pop() ?? ''
  const payloads = blocks
    .map(block =>
      block
        .split(/\r?\n/)
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trimStart())
        .join('\n'),
    )
    .filter(data => data !== '')
  return { payloads, rest }
}

/** One request's headers and params in the negotiated era. */
interface FramedRequest {
  readonly headers: Readonly<Record<string, string>>
  readonly params: JsonObject
}

type Era = { readonly kind: 'modern' } | { readonly kind: 'legacy'; readonly protocolVersion: string; readonly sessionId: string | undefined }

/** One short-lived connection: open, a few requests, done. Subscriptions live on the server, not in this object. */
export class McpEventsConnection {
  private era: Era | undefined

  constructor(
    private readonly target: McpServerTarget,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  private async post(input: {
    readonly body: JsonObject
    readonly headers: Readonly<Record<string, string>>
    readonly signal: AbortSignal | undefined
  }): Promise<Response> {
    const signal =
      input.signal === undefined ? AbortSignal.timeout(REQUEST_TIMEOUT_MS) : AbortSignal.any([input.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
    try {
      return await this.fetchImpl(this.target.url, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: { ...this.target.headers, ...input.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify(input.body),
      })
    } catch (cause) {
      throw new McpWireError({ kind: 'transport', message: `Could not reach the MCP server at ${new URL(this.target.url).origin}.`, cause })
    }
  }

  private async rpc(input: {
    readonly method: string
    readonly params: JsonObject
    readonly headers: Readonly<Record<string, string>>
    readonly signal: AbortSignal | undefined
  }): Promise<{ readonly result: JsonObject; readonly response: Response }> {
    const id = randomUUID()
    const response = await this.post({ body: { jsonrpc: '2.0', id, method: input.method, params: input.params }, headers: input.headers, signal: input.signal })
    const text = await readLimited(response)
    const message = messagesOf(response.headers.get('content-type') ?? '', text).find(candidate => candidate.id === id)
    if (message?.error !== undefined)
      throw new McpWireError({
        kind: 'rpc',
        status: response.status,
        code: message.error.code,
        message: message.error.message?.slice(0, 500) ?? 'The MCP server refused the request.',
        data: message.error.data,
      })
    if (!response.ok)
      throw new McpWireError({ kind: 'http', status: response.status, message: `The MCP server answered HTTP ${String(response.status)} to ${input.method}.` })
    if (message?.result === undefined) throw new McpWireError({ kind: 'protocol', message: `The MCP server sent no result for ${input.method}.` })
    return { result: message.result, response }
  }

  private async openModern(signal: AbortSignal | undefined): Promise<boolean> {
    try {
      const { result } = await this.rpc({
        method: 'server/discover',
        params: { _meta: MODERN_META },
        headers: { 'mcp-protocol-version': MODERN_PROTOCOL_VERSION, 'mcp-method': 'server/discover' },
        signal,
      })
      const discovered = decodeDiscover(result)
      if (Option.isNone(discovered) || discovered.value.supportedVersions?.includes(MODERN_PROTOCOL_VERSION) !== true) return false
      if (!supportsEvents(discovered.value.capabilities))
        throw new McpWireError({ kind: 'unsupported', message: 'This MCP server does not advertise MCP Events.' })
      this.era = { kind: 'modern' }
      return true
    } catch (error) {
      // An initialize-era server rejects server/discover; anything else is a real failure.
      if (error instanceof McpWireError && (error.kind === 'rpc' || error.kind === 'http' || error.kind === 'protocol')) return false
      throw error
    }
  }

  private async openLegacy(signal: AbortSignal | undefined): Promise<void> {
    const { result, response } = await this.rpc({
      method: 'initialize',
      params: { protocolVersion: LEGACY_PROTOCOL_VERSION, capabilities: { extensions: { [EVENTS_EXTENSION]: {} } }, clientInfo: CLIENT_INFO },
      headers: {},
      signal,
    })
    const initialized = decodeInitialize(result)
    if (Option.isNone(initialized) || !supportsEvents(initialized.value.capabilities))
      throw new McpWireError({ kind: 'unsupported', message: 'This MCP server does not advertise MCP Events.' })
    this.era = {
      kind: 'legacy',
      protocolVersion: initialized.value.protocolVersion ?? LEGACY_PROTOCOL_VERSION,
      sessionId: response.headers.get('mcp-session-id') ?? undefined,
    }
    const notified = await this.post({ body: { jsonrpc: '2.0', method: 'notifications/initialized' }, headers: this.legacyHeaders(), signal })
    await readLimited(notified)
  }

  private legacyHeaders(): Readonly<Record<string, string>> {
    const headers = new Headers()
    if (this.era?.kind !== 'legacy') return Object.fromEntries(headers)
    headers.set('mcp-protocol-version', this.era.protocolVersion)
    if (this.era.sessionId !== undefined) headers.set('mcp-session-id', this.era.sessionId)
    return Object.fromEntries(headers)
  }

  /** Negotiate MCP 2.0 when the server offers it, the initialize era otherwise; fail when Events is not advertised. */
  async open(signal?: AbortSignal): Promise<'modern' | 'legacy'> {
    if (this.era !== undefined) return this.era.kind
    if (await this.openModern(signal)) return 'modern'
    await this.openLegacy(signal)
    return 'legacy'
  }

  /** The headers and params of one request in the negotiated era (routing headers, session, `_meta`). */
  private framed(method: string, params: JsonObject): FramedRequest {
    const routing = new Headers({ 'mcp-method': method })
    const name = params.name
    if (typeof name === 'string') routing.set('mcp-name', nameHeader(name))
    if (this.era?.kind === 'modern') {
      const existing = Option.match(decodeMeta(params), { onNone: () => undefined, onSome: decoded => decoded._meta })
      routing.set('mcp-protocol-version', MODERN_PROTOCOL_VERSION)
      return { headers: Object.fromEntries(routing), params: { ...params, _meta: { ...existing, ...MODERN_META } } }
    }
    return { headers: { ...this.legacyHeaders(), ...Object.fromEntries(routing) }, params }
  }

  /** One `events/*` request; opens the connection on first use. */
  async request(method: string, params: JsonObject, signal?: AbortSignal): Promise<JsonObject> {
    await this.open(signal)
    const framed = this.framed(method, params)
    const { result } = await this.rpc({ method, params: framed.params, headers: framed.headers, signal })
    return result
  }

  /**
   * Open one push stream (`events/stream`) and hand each notification to `onFrame` as it arrives. Resolves when the
   * server ends the stream; rejects with an `rpc` error when the server refuses the subscription up front. There is no
   * request timeout: the caller aborts `signal` when the heartbeat stops (SEP-3415, 3 × heartbeatMs).
   */
  async stream(params: JsonObject, onFrame: (frame: StreamFrame) => void, signal: AbortSignal): Promise<void> {
    await this.open(signal)
    const id = randomUUID()
    const framed = this.framed('events/stream', params)
    let response: Response
    try {
      response = await this.fetchImpl(this.target.url, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: { ...this.target.headers, ...framed.headers, 'content-type': 'application/json', accept: 'text/event-stream, application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id, method: 'events/stream', params: framed.params }),
      })
    } catch (cause) {
      throw new McpWireError({ kind: 'transport', message: `Could not reach the MCP server at ${new URL(this.target.url).origin}.`, cause })
    }
    const contentType = response.headers.get('content-type') ?? ''
    if (!contentType.includes('text/event-stream')) {
      // A refusal comes back as a plain JSON-RPC error before any stream opens.
      const message = messagesOf(contentType, await readLimited(response)).find(candidate => candidate.id === id)
      if (message?.error !== undefined)
        throw new McpWireError({
          kind: 'rpc',
          status: response.status,
          code: message.error.code,
          message: message.error.message?.slice(0, 500) ?? 'The MCP server refused the stream.',
          data: message.error.data,
        })
      if (!response.ok)
        throw new McpWireError({ kind: 'http', status: response.status, message: `The MCP server answered HTTP ${String(response.status)} to events/stream.` })
      onFrame({ kind: 'end' })
      return
    }
    const reader = response.body?.getReader()
    if (reader === undefined) return onFrame({ kind: 'end' })
    // Closing the request is the unsubscribe: cancel the body as soon as the caller aborts, so the connection closes.
    const cancelOnAbort = () => void reader.cancel().catch(() => undefined)
    signal.addEventListener('abort', cancelOnAbort, { once: true })
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        if (buffer.length > MAX_STREAM_FRAME_BYTES)
          throw new McpWireError({ kind: 'protocol', message: `The MCP server sent a stream frame over ${String(MAX_STREAM_FRAME_BYTES)} bytes.` })
        const { payloads, rest } = takeSseBlocks(buffer)
        buffer = rest
        for (const payload of payloads) {
          const message = Option.flatMap(parseJsonText(payload), decodeStreamMessage)
          if (Option.isNone(message)) continue
          const { method, params: notificationParams, id: messageId, error } = message.value
          if (method !== undefined) onFrame({ kind: 'notification', method, params: notificationParams ?? {} })
          else if (messageId === id && error !== undefined)
            throw new McpWireError({
              kind: 'rpc',
              code: error.code,
              message: error.message?.slice(0, 500) ?? 'The MCP server ended the stream with an error.',
              data: error.data,
            })
          else if (messageId === id) {
            onFrame({ kind: 'end' })
            return
          }
        }
      }
    } catch (cause) {
      if (cause instanceof McpWireError) throw cause
      if (signal.aborted) return
      throw new McpWireError({ kind: 'transport', message: 'The push stream from the MCP server dropped.', cause })
    } finally {
      signal.removeEventListener('abort', cancelOnAbort)
      await reader.cancel().catch(() => undefined)
    }
    onFrame({ kind: 'end' })
  }
}
