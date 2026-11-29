import { Resolver } from 'node:dns'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import type { LookupFunction } from 'node:net'

/**
 * The GET behind the public-URL probe. A brand-new quick-tunnel hostname often fails on this machine's resolver for a
 * minute or two (Tailscale MagicDNS and other caching resolvers keep the first NXDOMAIN), while the rest of the internet
 * already reaches it. So a name that does not resolve locally is retried once through public resolvers; anything else
 * (refused, timeout, wrong answer) is reported as is.
 */

const PUBLIC_RESOLVERS = ['1.1.1.1', '8.8.8.8']
const MAX_BODY = 4_096

export type ProbeAnswer = { readonly status: number; readonly body: string }

const isNameNotFound = (error: unknown): boolean => error instanceof Error && 'code' in error && (error.code === 'ENOTFOUND' || error.code === 'EAI_AGAIN')

/** A `lookup` that asks the given DNS servers (A records), for one request. */
const lookupVia = (servers: ReadonlyArray<string>): LookupFunction => {
  const resolver = new Resolver({ timeout: 4_000, tries: 1 })
  resolver.setServers([...servers])
  return (hostname, options, callback) => {
    resolver.resolve4(hostname, (error, addresses) => {
      const first = addresses?.[0]
      if (error !== null || first === undefined) {
        callback(error ?? Object.assign(new Error(`${hostname} has no A record`), { code: 'ENOTFOUND' }), '', 4)
        return
      }
      if (options.all === true)
        callback(
          null,
          addresses.map(address => ({ address, family: 4 })),
        )
      else callback(null, first, 4)
    })
  }
}

const get = (url: string, input: { readonly lookup: LookupFunction | undefined; readonly signal: AbortSignal }): Promise<ProbeAnswer> =>
  new Promise((resolve, reject) => {
    const target = new URL(url)
    const request = (target.protocol === 'https:' ? httpsRequest : httpRequest)(
      target,
      { method: 'GET', signal: input.signal, lookup: input.lookup, headers: { accept: 'text/plain' } },
      response => {
        const chunks: Buffer[] = []
        let size = 0
        response.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size <= MAX_BODY) chunks.push(chunk)
        })
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }))
        response.on('error', reject)
      },
    )
    request.on('error', reject)
    request.end()
  })

/** GET `url`; when its name does not resolve here, once more through public resolvers. */
const probeGet = async (url: string, signal: AbortSignal, publicResolvers: ReadonlyArray<string> = PUBLIC_RESOLVERS): Promise<ProbeAnswer> => {
  try {
    return await get(url, { lookup: undefined, signal })
  } catch (error) {
    if (!isNameNotFound(error) || publicResolvers.length === 0) throw error
    return get(url, { lookup: lookupVia(publicResolvers), signal })
  }
}

export class ProbeRequest {
  static readonly get = probeGet
  static readonly isNameNotFound = isNameNotFound
  static readonly lookupVia = lookupVia
}
