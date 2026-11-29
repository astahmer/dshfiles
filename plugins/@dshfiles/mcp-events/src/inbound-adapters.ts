import { randomUUID } from 'node:crypto'
import type { IncomingHttpHeaders } from 'node:http'
import { isUtf8 } from 'node:buffer'
import { Option, Schema } from 'effect'
import { decodeControl, decodeOccurrence, SUBSCRIPTION_HEADER } from './protocol.js'
import { StandardWebhooks } from './standard-webhooks.js'
import type { InboundEvent, Route } from './store.js'

/**
 * How one kind of sender proves itself and what its POST means. The receiver owns HTTP, limits and durability;
 * an adapter only authenticates one request against its route and turns it into events (or an immediate reply).
 * Add a sender (a Grok routine with its own signature, GitHub's HMAC, …) by adding an adapter here.
 */
export interface InboundRequest {
  readonly headers: IncomingHttpHeaders
  readonly body: Buffer
  readonly nowSeconds: number
}

export type InboundOutcome =
  /** Answer now without storing anything: a refusal, or a challenge echo. */
  | { readonly kind: 'reply'; readonly status: number; readonly body?: Readonly<Record<string, Schema.Json>>; readonly reason: string }
  /** Persist these events durably, then answer 2xx. */
  | {
      readonly kind: 'accept'
      readonly deliveryId: string
      readonly events: ReadonlyArray<InboundEvent>
      readonly cursor?: string | null
      /** The sender ended this route (an MCP `terminated` envelope); mark it failed after storing. */
      readonly terminated?: string
    }

export interface InboundAdapter {
  readonly id: string
  readonly description: string
  readonly handle: (route: Route, request: InboundRequest) => InboundOutcome
}

const header = (headers: IncomingHttpHeaders, name: string): string | undefined => {
  const value = headers[name]
  return typeof value === 'string' ? value : undefined
}

const refuse = (status: number, reason: string): InboundOutcome => ({ kind: 'reply', status, reason, body: { error: reason } })

const mediaType = (headers: IncomingHttpHeaders): string => (header(headers, 'content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? ''

const decodeJsonText = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))
const parseJson = (body: Buffer): Option.Option<Schema.Json> => (isUtf8(body) ? decodeJsonText(body.toString('utf8')) : Option.none())

const decodeObject = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Json))

/** MCP Events webhook delivery: Standard Webhooks signature with the subscription's secret, plus control envelopes. */
export const mcpEventsAdapter: InboundAdapter = {
  id: 'mcp-events',
  description: 'MCP Events webhook delivery (SEP-3415), signed with the subscription secret.',
  handle: (route, request) => {
    const mcp = route.mcp
    if (mcp === null) return refuse(404, 'This route is not an MCP Events subscription.')
    const verdict = StandardWebhooks.verify({
      secret: mcp.secret,
      id: header(request.headers, 'webhook-id'),
      timestamp: header(request.headers, 'webhook-timestamp'),
      signature: header(request.headers, 'webhook-signature'),
      body: request.body,
      nowSeconds: request.nowSeconds,
    })
    if (verdict === 'malformed') return refuse(400, 'Missing or malformed Standard Webhooks headers.')
    if (verdict !== 'valid') return refuse(401, verdict === 'stale-timestamp' ? 'The webhook timestamp is too old or in the future.' : 'Invalid signature.')
    if (mediaType(request.headers) !== 'application/json') return refuse(415, 'Send application/json.')
    const parsed = Option.flatMap(parseJson(request.body), decodeObject)
    if (Option.isNone(parsed)) return refuse(400, 'The body is not a JSON object.')
    // The route's own secret already authenticated this body. `X-MCP-Subscription-Id` is a routing hint only, and it
    // changes when a moved public URL re-subscribes, so it scopes the delivery id rather than being enforced.
    const subscriptionHint = header(request.headers, SUBSCRIPTION_HEADER) ?? ''
    const deliveryId = `${subscriptionHint}:${header(request.headers, 'webhook-id') ?? randomUUID()}`
    if ('type' in parsed.value) {
      const control = decodeControl(parsed.value)
      if (Option.isNone(control)) return refuse(400, 'Unknown control envelope.')
      const message = control.value
      if (message.type === 'verification') return { kind: 'reply', status: 200, body: { challenge: message.challenge }, reason: 'verification' }
      // Until subscribe has returned the id, deliveries are refused retryably (SEP-3415 “subscribe and delivery race”).
      if (mcp.subscriptionId === null) return refuse(503, 'The subscription is still being set up; retry shortly.')
      const now = new Date(request.nowSeconds * 1000).toISOString()
      if (message.type === 'gap')
        return {
          kind: 'accept',
          deliveryId,
          cursor: message.cursor ?? null,
          events: [
            {
              eventId: `gap:${deliveryId}`,
              name: 'mcp-events.gap',
              timestamp: now,
              kind: 'notice',
              data: { notice: `The server reports that some ${mcp.name} events were missed. Read the source directly if the gap matters.` },
            },
          ],
        }
      return {
        kind: 'accept',
        deliveryId,
        terminated: message.error.message.slice(0, 300),
        events: [
          {
            eventId: `terminated:${deliveryId}`,
            name: 'mcp-events.terminated',
            timestamp: now,
            kind: 'notice',
            data: {
              notice: `The server ended the ${mcp.name} subscription; no more of these events will arrive. Subscribe again if it should continue.`,
              error: { code: message.error.code, message: message.error.message.slice(0, 300) },
            },
          },
        ],
      }
    }
    if (mcp.subscriptionId === null) return refuse(503, 'The subscription is still being set up; retry shortly.')
    const occurrence = decodeOccurrence(parsed.value)
    if (Option.isNone(occurrence)) return refuse(400, 'The body is not an MCP event occurrence.')
    if (occurrence.value.name !== mcp.name) return refuse(400, `This subscription receives ${mcp.name}, not ${occurrence.value.name}.`)
    return {
      kind: 'accept',
      deliveryId,
      cursor: occurrence.value.cursor ?? null,
      events: [
        { eventId: occurrence.value.eventId, name: occurrence.value.name, timestamp: occurrence.value.timestamp, data: occurrence.value.data, kind: 'event' },
      ],
    }
  },
}

/**
 * The adapter for a route. Generic webhooks moved to @dshfiles/project-automations (signed, templated, project-scoped);
 * a webhook route stored by an older version has none, so its URL answers 410 Gone and the sender stops.
 */
export const adapterFor = (route: Route): InboundAdapter | undefined => (route.kind === 'mcp-events' ? mcpEventsAdapter : undefined)
