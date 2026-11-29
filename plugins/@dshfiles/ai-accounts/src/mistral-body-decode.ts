import { pluginAttributes, withSpan } from '@dshfiles/dshx/tracing'

export type MistralBodyStage = 'models' | 'subscription' | 'budget'
export type MistralBodyFailure = 'already-consumed' | 'unreadable' | 'invalid-json' | 'invalid-payload'

/** Bounded diagnostics, not the provider's raw error/body (which can contain private data). */
export class MistralBodyDecodeFailure extends Error {
  constructor(readonly stage: MistralBodyStage, readonly category: MistralBodyFailure) {
    super(`Could not read the Mistral ${stage} response (${category}). Retry the quota read; if it persists, report the stage and category with the deployed version. This does not prove quota exhaustion.`)
    this.name = 'MistralBodyDecodeFailure'
  }
}

/** One body read and validation, inside its own span: the HTTP request span ends at response headers. */
export const decodeMistralBody = <T>(response: Response, stage: MistralBodyStage, decode: (value: unknown) => T): Promise<T> =>
  withSpan('ai-accounts mistral body decode', {
    attributes: {
      ...pluginAttributes({ plugin: 'ai-accounts', attributes: { provider: 'mistral', stage } }),
      'http.response.status_code': response.status,
    },
  }, async span => {
    const fail = (category: MistralBodyFailure): never => {
      span.setAttribute('dshx.ai-accounts.body_failure', category)
      throw new MistralBodyDecodeFailure(stage, category)
    }
    // Observe pre-existing consumption. Do not clone or retry a read to hide the unknown owner.
    if (response.bodyUsed) return fail('already-consumed')
    let payload: unknown
    try { payload = await response.json() } catch (cause) {
      return fail(cause instanceof SyntaxError ? 'invalid-json' : 'unreadable')
    }
    try { return decode(payload) } catch {
      return fail('invalid-payload')
    }
  })
