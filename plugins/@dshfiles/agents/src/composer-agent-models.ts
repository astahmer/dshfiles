import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { Agent } from './agent.js'
import { AgentDispatch, type AgentModelSelection } from './dispatch.js'

/** A model route as the draft and the agent record it. */
export interface ComposerModelRoute {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string | undefined
}

const sameRoute = (a: ComposerModelRoute, b: ComposerModelRoute): boolean =>
  a.provider === b.provider && a.model === b.model && (a.reasoningEffort ?? null) === (b.reasoningEffort ?? null)

/**
 * The model an agent pick in a new thread's chip put on the draft, by Session id, until that thread's first send. It
 * tells the two owners of a draft's model apart: a draft model equal to it came from the agent, so a later agent or the
 * first send may replace it; any other draft model is the person's own pick, made after the agent's, and stays. A
 * model picked before the agent is overwritten by the pick, so it never counts. Presentation state of one draft: not
 * persisted, no agent tool.
 */
const staged = new Map<string, ComposerModelRoute>()

export const ComposerAgentModels = {
  get: (sessionId: string): ComposerModelRoute | null => staged.get(sessionId) ?? null,
  /** Remember the route an agent pick staged; null forgets it (the thread was sent). */
  set: (sessionId: string, route: ComposerModelRoute | null): void => {
    if (route === null) staged.delete(sessionId)
    else staged.set(sessionId, { provider: route.provider, model: route.model, reasoningEffort: route.reasoningEffort })
  },
  /** True when the person picked the draft's model themselves after any agent pick: their pick stays. */
  manual: (sessionId: string, draftModel: ComposerModelRoute | undefined): boolean => {
    if (draftModel === undefined) return false
    const agentModel = staged.get(sessionId)
    return agentModel === undefined || !sameRoute(agentModel, draftModel)
  },
  /**
   * Show a picked agent's model on the draft right away, as the first send would apply it, and remember it as the
   * agent's. An agent without a route of its own leaves the model as it is. A failed step is logged: the first send
   * still applies the agent's model.
   */
  follow: async (input: {
    readonly sessionId: string
    readonly agent: Agent
    readonly applyModel: (selection: AgentModelSelection) => Promise<string | null>
  }): Promise<void> => {
    // SAFETY: the chip names the Session of the draft it sits in.
    const selection = AgentDispatch.modelSelection(input.sessionId as SessionId, input.agent.route)
    if (selection === null) return
    ComposerAgentModels.set(input.sessionId, selection)
    const reason = await input.applyModel(selection).catch((cause: unknown) => (cause instanceof Error ? cause.message : String(cause)))
    if (reason !== null) console.warn(`agents: new thread ${input.sessionId} kept its model for @${input.agent.handle} until send: ${reason}`)
  },
}
