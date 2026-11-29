import type { Context } from '@deepseek-ai/cordis'
import type { TypertGateway } from '@deepseek-ai/dsh-api-gateway'
import type {} from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-user-questions'

const maxSessionsWithInput = 200

type InputKind = 'question' | 'approval'

export interface OwnerInputRow {
  readonly sessionId: string
  readonly kinds: readonly InputKind[]
}

/** Undefined means the metadata limit was exceeded, not an authoritative empty snapshot. */
export const readOwnerInput = (gateway: TypertGateway): readonly OwnerInputRow[] | undefined => {
  const bySession = new Map<string, Set<InputKind>>()
  for (const { agentId, event } of gateway.getPendingRemoteEvents()) {
    const kind = event === 'approval/request' ? 'approval' : event === 'user-questions/request' ? 'question' : undefined
    if (kind === undefined) continue
    if (agentId.length === 0 || agentId.length > 256) return undefined
    const kinds = bySession.get(agentId) ?? new Set<InputKind>()
    kinds.add(kind)
    bySession.set(agentId, kinds)
    if (bySession.size > maxSessionsWithInput) return undefined
  }
  return [...bySession.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([sessionId, kinds]) => ({ sessionId, kinds: [...kinds].sort() }))
}

/** Observe the native lifecycle without becoming an answerer, claiming timed waits or retaining request values. */
export const observeOwnerInput = (ctx: Context, onChange: () => void): (() => void) => {
  let active = true
  let scheduled: ReturnType<typeof setImmediate> | undefined
  const touch = () => {
    if (!active || scheduled !== undefined) return
    // The native Remote source queues the waterfall synchronously, then the Gateway receives it in a microtask.
    // Sample after that entire microtask handoff, not ahead of insertion into the authoritative pending map.
    scheduled = setImmediate(() => {
      scheduled = undefined
      onChange()
    })
  }
  const pass = <A>(next: () => Promise<A>): Promise<A> => {
    touch()
    try {
      return next().finally(touch)
    } catch (error) {
      touch()
      throw error
    }
  }
  const stopQuestion = ctx.on('user-questions/request', (_request, next) => pass(next), { prepend: true })
  const stopApproval = ctx.on('approval/request', (_request, next) => pass(next), { prepend: true })
  return () => {
    active = false
    clearImmediate(scheduled)
    stopQuestion()
    stopApproval()
  }
}
