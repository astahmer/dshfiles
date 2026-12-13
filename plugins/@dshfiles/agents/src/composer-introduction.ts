import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { boundContextSummary, createUserMessage, type ContextFormed, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import type { ComposerIntroduction } from './store.js'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'dshfiles-configured-agent': { readonly kind: 'dshfiles-configured-agent'; readonly requestId: string } & ContextFormed
  }
}

export const COMPOSER_INTRO_KIND = 'dshfiles-configured-agent'
export const humanRequestIdOf = (message: UserMessage): string | undefined =>
  message.source.kind === 'user' && !('principal' in message.source) && 'rpcId' in message.source && typeof message.source.rpcId === 'string'
    ? message.source.rpcId : undefined

export const startedComposerSession = (events: readonly SessionEvent[]): boolean =>
  events.some(event => event.type === 'user/message' && event.data.source.kind === 'user'
    || event.type === 'agent/inbox/spliced' && event.data.inserted.some(message => message.source.kind === 'user'))

/** Return a separate notice before exactly the admitted human message, never instead of it. */
export function admitComposerIntroduction(agent: Pick<Agent, 'id' | 'session'>, decision: PreStepDecision, intro: ComposerIntroduction): PreStepDecision {
  if (decision.kind !== 'enter' || String(agent.id) !== intro.sessionId || agent.session.header.createdAt !== intro.sessionCreatedAt) return decision
  const matched = decision.messages.findIndex(message => humanRequestIdOf(message) === intro.requestId)
  if (matched < 0) return decision
  const events = agent.session.snapshotEvents()
  if (events.some(event => event.type === 'user/message' && event.data.source.kind === COMPOSER_INTRO_KIND && event.data.source.requestId === intro.requestId)) return decision
  const alreadyStarted = decision.messages.slice(0, matched).some(message => message.source.kind === 'user')
    || events.some(event => event.type === 'user/message' && event.data.source.kind === 'user')
  const summary = alreadyStarted ? 'Agent setup skipped' : `Configured agent @${intro.handle}`
  const text = alreadyStarted
    ? `The configured introduction for @${intro.handle} was not applied because another message started this thread. Start a new thread with @${intro.handle} to use its instructions.`
    : intro.text
  const context = createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: COMPOSER_INTRO_KIND, requestId: intro.requestId, form: 'notice', summary: boundContextSummary(summary) },
  })
  return { ...decision, messages: [...decision.messages.slice(0, matched), context, ...decision.messages.slice(matched)] }
}
