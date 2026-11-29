import type { EventsStatus, RouteView } from './events-api.js'

/** Why one thread receives a subscription's events. */
export type ThreadListening =
  | { readonly kind: 'thread'; readonly route: RouteView }
  | { readonly kind: 'agent-inbox'; readonly route: RouteView; readonly handle: string }
  | { readonly kind: 'agent-key'; readonly route: RouteView; readonly handle: string; readonly key: string }

const live = (route: RouteView): boolean => route.status !== 'failed'

/**
 * The subscriptions whose events reach this thread: its own, and the standing subscriptions of the agent whose inbox or
 * per-key thread it is. A failed subscription is left out: it no longer listens.
 */
const forThread = (status: EventsStatus, sessionId: string): ThreadListening[] => {
  const result: ThreadListening[] = []
  for (const route of status.routes.filter(live)) {
    const owner = route.owner
    if (owner.kind === 'thread') {
      if (owner.sessionId === sessionId) result.push({ kind: 'thread', route })
      continue
    }
    const agent = status.agents.find(entry => entry.handle === owner.handle)
    if (agent === undefined) continue
    if (owner.routing === 'per-key') {
      const keyed = agent.keyedThreads.find(entry => entry.sessionId === sessionId)
      if (keyed !== undefined) result.push({ kind: 'agent-key', route, handle: owner.handle, key: keyed.key })
      // Events without the key go to the inbox.
      else if (agent.inbox === sessionId) result.push({ kind: 'agent-inbox', route, handle: owner.handle })
    } else if (agent.inbox === sessionId) result.push({ kind: 'agent-inbox', route, handle: owner.handle })
  }
  return result
}

/** An agent's standing subscriptions that still listen. */
const forAgent = (status: EventsStatus, handle: string): RouteView[] =>
  status.routes.filter(route => live(route) && route.owner.kind === 'agent' && route.owner.handle === handle)

/** One line on where a subscription's events go, for the thread header. */
const receiverLine = (entry: ThreadListening): string => {
  if (entry.kind === 'thread') return 'This thread'
  if (entry.kind === 'agent-inbox') return `@${entry.handle}'s inbox (this thread)`
  return `@${entry.handle}, one thread per ${entry.route.owner.kind === 'agent' ? (entry.route.owner.keyPath ?? 'key') : 'key'} (this one: ${entry.key})`
}

/** What stopping does, said before the user confirms. */
const stopEffect = (route: RouteView): string =>
  route.owner.kind === 'agent'
    ? `Ends @${route.owner.handle}'s standing subscription for all its threads.`
    : route.mcp?.mode === 'push'
      ? 'Closes the stream; this thread stops receiving these events.'
      : 'Unsubscribes on the server; this thread stops receiving these events.'

const whatLine = (route: RouteView): string =>
  route.mcp === null ? route.label : `${route.mcp.serverId} · ${route.mcp.name} · ${route.mcp.mode} · ${String(route.received)} received`

export class Listening {
  static readonly forThread = forThread
  static readonly forAgent = forAgent
  static readonly receiverLine = receiverLine
  static readonly stopEffect = stopEffect
  static readonly whatLine = whatLine
}
