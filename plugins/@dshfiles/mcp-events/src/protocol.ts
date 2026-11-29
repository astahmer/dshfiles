import { Schema } from 'effect'

/**
 * The MCP Events extension: SEP-3415 (`io.modelcontextprotocol/events`, Final, merged 2026-11-19 as
 * modelcontextprotocol/modelcontextprotocol 8a18b4b3) and the ChatGPT-compatible profile OpenAI documents at
 * developers.openai.com/plugins/build/mcp-events. Push (`events/stream`) and webhook (`events/subscribe`) delivery are
 * implemented; poll is not, on purpose: events should arrive, not be fetched.
 */

export const EVENTS_EXTENSION = 'io.modelcontextprotocol/events'
/** MCP 2.0: stateless requests after `server/discover`. */
export const MODERN_PROTOCOL_VERSION = '2026-07-28'
/** The `initialize` era, still what ChatGPT and most deployed servers accept. */
export const LEGACY_PROTOCOL_VERSION = '2025-06-18'

export const SUBSCRIPTION_HEADER = 'x-mcp-subscription-id'
/** MCP Events caps one webhook body at 256 KiB. */
export const MAX_WEBHOOK_BODY_BYTES = 256 * 1024

const jsonObject = Schema.Record(Schema.String, Schema.Json)

/** One `events/list` entry. Unknown fields are kept out; the schemas stay opaque JSON. */
export const eventDescriptorSchema = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  description: Schema.optional(Schema.String),
  delivery: Schema.optional(Schema.Array(Schema.String)),
  inputSchema: Schema.optional(jsonObject),
  payloadSchema: Schema.optional(jsonObject),
})
export type EventDescriptor = typeof eventDescriptorSchema.Type

export const listResultSchema = Schema.Struct({
  events: Schema.Array(eventDescriptorSchema),
  nextCursor: Schema.optional(Schema.NullOr(Schema.String)),
})

export const subscribeResultSchema = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
  refreshBefore: Schema.optional(Schema.NullOr(Schema.String)),
  cursor: Schema.optional(Schema.NullOr(Schema.String)),
  truncated: Schema.optional(Schema.Boolean),
})
export type SubscribeResult = typeof subscribeResultSchema.Type

/** One event occurrence, as POSTed to the callback URL. */
export const occurrenceSchema = Schema.Struct({
  eventId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  timestamp: Schema.String.check(Schema.isMaxLength(64)),
  data: Schema.Json,
  cursor: Schema.optional(Schema.NullOr(Schema.String)),
})
export type EventOccurrence = typeof occurrenceSchema.Type

const remoteErrorSchema = Schema.Struct({
  code: Schema.Number,
  message: Schema.String,
  data: Schema.optional(Schema.Json),
})

/** Bodies with a top-level `type` are protocol control messages, never application events. */
export const controlSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal('verification'), challenge: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024)) }),
  Schema.Struct({ type: Schema.Literal('gap'), cursor: Schema.optional(Schema.NullOr(Schema.String)) }),
  Schema.Struct({ type: Schema.Literal('terminated'), error: remoteErrorSchema }),
])
export type ControlMessage = typeof controlSchema.Type

/** The delivery modes this client uses, best first: push needs no public URL, webhook does. */
export const deliveryModes = ['push', 'webhook'] as const
export type DeliveryMode = (typeof deliveryModes)[number]

/** The mode to use for one event type: push when offered (and not disabled), else webhook, else none. */
export const chooseDelivery = (offered: ReadonlyArray<string> | undefined, preferPush: boolean): DeliveryMode | undefined => {
  // A server that omits `delivery` predates the field; webhook is what such servers offered.
  const modes = offered ?? ['webhook']
  if (preferPush && modes.includes('push')) return 'push'
  if (modes.includes('webhook')) return 'webhook'
  if (modes.includes('push')) return 'push'
  return undefined
}

const cursorField = Schema.optional(Schema.NullOr(Schema.String))

/** `notifications/events/*` on a push stream (SEP-3415 §Push-Based Delivery). */
export const pushActiveSchema = Schema.Struct({ cursor: cursorField, truncated: Schema.optional(Schema.Boolean), heartbeatMs: Schema.optional(Schema.Number) })
export const pushHeartbeatSchema = Schema.Struct({ cursor: cursorField })
export const pushErrorSchema = Schema.Struct({ error: remoteErrorSchema })

export const decodePushActive = Schema.decodeUnknownOption(pushActiveSchema)
export const decodePushHeartbeat = Schema.decodeUnknownOption(pushHeartbeatSchema)
export const decodePushError = Schema.decodeUnknownOption(pushErrorSchema)

export const decodeOccurrence = Schema.decodeUnknownOption(occurrenceSchema)
export const decodeControl = Schema.decodeUnknownOption(controlSchema)
export const decodeListResult = Schema.decodeUnknownOption(listResultSchema)
export const decodeSubscribeResult = Schema.decodeUnknownOption(subscribeResultSchema)

/** JSON with sorted object keys, so equal subscription arguments compare equal. */
export const canonicalJson = (value: Schema.Json): string => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value instanceof Object) {
    const entries = Object.entries(value).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(',')}}`
  }
  return JSON.stringify(value)
}
