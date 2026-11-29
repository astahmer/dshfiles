import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import type { TypertGateway } from '@deepseek-ai/dsh-api-gateway'
import { Schema } from 'effect'
import { observeOwnerInput, readOwnerInput } from './owner-input-observer.js'

export const ownerInputPath = '/api/dshfiles-multi-host/input-v1'
export const ownerInputContentType = 'application/x-ndjson'
export const maxOwnerInputFrameBytes = 384 * 1024

const inputRows = Schema.Array(
  Schema.Struct({
    sessionId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
    kinds: Schema.Array(Schema.Literals(['question', 'approval'])).check(Schema.isMinLength(1), Schema.isMaxLength(2)),
  }),
).check(Schema.isMaxLength(200))
const ownerInputFrame = Schema.Union([
  Schema.Struct({ type: Schema.Literal('snapshot'), rows: inputRows }),
  Schema.Struct({ type: Schema.Literals(['unknown', 'heartbeat']) }),
])

export type OwnerInputFrame = typeof ownerInputFrame.Type
export const decodeOwnerInputFrame = Schema.decodeUnknownEffect(Schema.fromJsonString(ownerInputFrame), { onExcessProperty: 'error' })

/** One public owner-only Connection route. Subscribers retain only the current complete snapshot. */
export const ownerInputRoute = (ctx: Context, gateway: TypertGateway) => {
  const subscribers = new Set<(() => void) & { readonly close: () => void }>()
  let serialized = ''
  const refresh = () => {
    if (subscribers.size === 0) return
    const rows = readOwnerInput(gateway)
    serialized = JSON.stringify(rows === undefined ? { type: 'unknown' } : { type: 'snapshot', rows }) + '\n'
    for (const subscriber of subscribers) subscriber()
  }
  let closed = false
  const pulses = new Set<() => void>()
  let timer: ReturnType<typeof setInterval> | undefined
  const stop = observeOwnerInput(ctx, refresh)
  const route: ConnectionFetchRoute = {
    path: ownerInputPath,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async request => {
      if (closed || subscribers.size >= 32) return new Response(null, { status: 503 })
      const encoder = new TextEncoder()
      const heartbeat = encoder.encode('{"type":"heartbeat"}\n')
      let close = () => {}
      let publish = () => {}
      let cancel = () => {}
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          let sent: string | undefined
          let active = true
          const emit = (frame: Uint8Array): void => {
            controller.enqueue(frame)
          }
          publish = () => {
            if (!active || (controller.desiredSize ?? 0) <= 0 || sent === serialized) return
            sent = serialized
            emit(encoder.encode(serialized))
          }
          const pulse = () => {
            if (active && (controller.desiredSize ?? 0) > 0) emit(heartbeat)
          }
          const dispose = (end: boolean) => {
            if (!active) return
            active = false
            subscribers.delete(notify)
            pulses.delete(pulse)
            if (subscribers.size === 0) {
              clearInterval(timer)
              timer = undefined
              serialized = ''
            }
            request.signal.removeEventListener('abort', close)
            if (end) controller.close()
          }
          close = () => dispose(true)
          const notify = Object.assign(publish, { close })
          cancel = () => dispose(false)
          subscribers.add(notify)
          pulses.add(pulse)
          // One lease heartbeat for all readers; it heals a missed notification without repeated requests.
          timer ??= setInterval(() => {
            refresh()
            for (const heartbeat of pulses) heartbeat()
          }, 15_000)
          if (request.signal.aborted) close()
          else {
            request.signal.addEventListener('abort', close, { once: true })
            refresh()
          }
        },
        pull() {
          publish()
        },
        cancel() {
          cancel()
        },
      })
      return new Response(body, { headers: { 'content-type': ownerInputContentType, 'cache-control': 'no-store' } })
    },
  }
  return {
    route,
    close: () => {
      closed = true
      stop()
      for (const subscriber of subscribers) subscriber.close()
    },
  }
}
