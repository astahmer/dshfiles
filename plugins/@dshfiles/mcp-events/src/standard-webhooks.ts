import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

/**
 * Standard Webhooks (https://www.standardwebhooks.com) signing, as MCP Events webhook delivery requires: the
 * signature is `v1,<base64 HMAC-SHA256(key, "<id>.<timestamp>.<body>")>` and the key is the base64 part of a
 * `whsec_` secret. A header may carry several space-separated signatures during key rotation.
 */

const SECRET_PREFIX = 'whsec_'
/** Deliveries signed further than this from now are refused, so a captured request cannot be replayed later. */
const SIGNATURE_TOLERANCE_SECONDS = 5 * 60

export type SignatureVerdict = 'valid' | 'invalid-signature' | 'stale-timestamp' | 'malformed'

/** A fresh `whsec_` secret with 32 random bytes; MCP Events requires 24 to 64. */
const generateSecret = (): string => `${SECRET_PREFIX}${randomBytes(32).toString('base64')}`

const keyOf = (secret: string): Buffer | undefined => {
  if (!secret.startsWith(SECRET_PREFIX)) return undefined
  const key = Buffer.from(secret.slice(SECRET_PREFIX.length), 'base64')
  return key.length >= 24 && key.length <= 64 ? key : undefined
}

const isSecret = (secret: string): boolean => keyOf(secret) !== undefined

const signWith = (key: Buffer, id: string, timestamp: string, body: Buffer | string): string =>
  createHmac('sha256', key).update(`${id}.${timestamp}.`).update(body).digest('base64')

/** The `webhook-signature` header value for one delivery. */
const sign = (input: { readonly secret: string; readonly id: string; readonly timestamp: number; readonly body: Buffer | string }): string => {
  const key = keyOf(input.secret)
  if (key === undefined) throw new Error('A Standard Webhooks secret is whsec_ followed by 24 to 64 base64 bytes.')
  return `v1,${signWith(key, input.id, String(input.timestamp), input.body)}`
}

/** Check one delivery against a secret; `nowSeconds` is injectable for tests. */
const verify = (input: {
  readonly secret: string
  readonly id: string | undefined
  readonly timestamp: string | undefined
  readonly signature: string | undefined
  readonly body: Buffer
  readonly nowSeconds: number
}): SignatureVerdict => {
  const key = keyOf(input.secret)
  if (key === undefined || input.id === undefined || input.timestamp === undefined || input.signature === undefined) return 'malformed'
  if (!/^[0-9]{1,12}$/.test(input.timestamp)) return 'malformed'
  if (Math.abs(input.nowSeconds - Number(input.timestamp)) > SIGNATURE_TOLERANCE_SECONDS) return 'stale-timestamp'
  const expected = Buffer.from(signWith(key, input.id, input.timestamp, input.body), 'base64')
  for (const candidate of input.signature.split(' ')) {
    const [version, value] = candidate.split(',', 2)
    if (version !== 'v1' || value === undefined) continue
    const presented = Buffer.from(value, 'base64')
    if (presented.length === expected.length && timingSafeEqual(presented, expected)) return 'valid'
  }
  return 'invalid-signature'
}

/** Standard Webhooks secrets, signatures and verification. */
export class StandardWebhooks {
  static readonly toleranceSeconds = SIGNATURE_TOLERANCE_SECONDS
  static readonly generateSecret = generateSecret
  static readonly isSecret = isSecret
  static readonly sign = sign
  static readonly verify = verify
}
