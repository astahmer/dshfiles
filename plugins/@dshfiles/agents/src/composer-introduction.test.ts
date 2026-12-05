import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createUserMessage, LlmAdapter, LlmRuntime, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { Session, SessionStore, type SessionEvent } from '@deepseek-ai/dsh-session'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { ToolRuntime } from '@deepseek-ai/dsh-tools'
import { expect, it } from 'vitest'
import { admitComposerIntroduction, humanRequestIdOf, startedComposerSession } from './composer-introduction.js'
import type { ComposerIntroduction } from './store.js'

const intro: ComposerIntroduction = { sessionId: 'fixture', sessionCreatedAt: 100, requestId: 'r1', handle: 'luna', text: 'Synthetic configured agent description and instructions', expiresAt: 1000 }
const prompt = '  @{luna} Write the notes\n\n---\n\nAs typed.   \n'

class RecordingAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'Done' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Done' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

const typesAndTexts = (events: readonly SessionEvent[]) => events.flatMap(event => event.type === 'user/message'
  ? [[event.data.source.kind, ...event.data.content.map(block => block.type === 'text' ? block.text : block.type)]]
  : [])

async function runFixture(take: 'matched' | 'concurrent' | 'same-step' | 'both-staged', text = prompt) {
  const ctx = new Context()
  try {
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolExecutor)
    await ctx.plugin(TokenMeter)
    await ctx.plugin(AgentLoop)
    const adapter = new RecordingAdapter()
    ctx.llm.registerAdapter(['recording'], adapter)
    const sessionId = SessionId(intro.sessionId)
    const options = { provider: 'recording', model: 'synthetic' }
    const sender = await ctx.agents.create({ sessionId, agentOptions: options })
    try {
      const agent = sender.agent
      const staged = { ...intro, sessionCreatedAt: agent.session.header.createdAt }
      expect(startedComposerSession(agent.session.snapshotEvents())).toBe(false)
      const alsoStaged = { ...staged, requestId: 'r0', handle: 'other', text: 'Other agent intro' }
      agent.ctx.on('agent/pre-step', async (_payload, next) => {
        const decision = await next()
        return admitComposerIntroduction(agent, take === 'both-staged' ? admitComposerIntroduction(agent, decision, alsoStaged) : decision, staged)
      })
      // The controller supplies this native source from its accepted request, not the text or HTML of the prompt.
      const send = async (body: string, requestId: string) => {
        const message = createUserMessage({ content: [{ type: 'text', text: body }], source: { kind: 'user', rpcId: requestId } })
        expect(humanRequestIdOf(message)).toBe(requestId)
        agent.followup(message)
        await agent.whenIdle()
      }
      if (take === 'same-step' || take === 'both-staged') {
        await agent.runMaintenance(async () => {
          agent.steer(createUserMessage({ content: [{ type: 'text', text: 'Another pane won' }], source: { kind: 'user', rpcId: 'r0' } }))
          agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user', rpcId: intro.requestId } }))
        })
        await agent.whenIdle()
      } else {
        if (take === 'concurrent') await send('Another pane won', 'r0')
        await send(text, intro.requestId)
      }
      const events = agent.session.snapshotEvents()
      const matching = createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user', rpcId: intro.requestId } })
      const replay = { kind: 'enter' as const, messages: [matching] }
      expect(admitComposerIntroduction(agent, replay, staged)).toBe(replay)
      const reopened = Session.create(SessionId('reopened'), structuredClone(events))
      return { requests: adapter.requests, loaded: typesAndTexts(reopened.snapshotEvents()), events }
    } finally {
      await sender.dispose()
    }
  } finally {
    await ctx.fiber.dispose()
  }
}

const userTexts = (request: GenerateOptions | undefined) => request?.messages.flatMap(message => message.role === 'user'
  ? message.content.flatMap(block => block.type === 'text' ? [block.text] : [])
  : [])

it.each([prompt, '@{luna}', '@luna'])('replays literal human text and separate configured context from the native Session: %j', async text => {
  const { requests, loaded } = await runFixture('matched', text)
  expect(loaded).toEqual([['dshfiles-configured-agent', intro.text], ['user', text]])
  expect(userTexts(requests[0])).toEqual([intro.text, text])
})

it('never lends the introduction to a concurrent native request or drops the accepted human prompt', async () => {
  const { requests, loaded, events } = await runFixture('concurrent')
  expect(startedComposerSession(events)).toBe(true)
  expect(userTexts(requests[0])).toEqual(['Another pane won'])
  expect(userTexts(requests[1])).not.toContain(intro.text)
  expect(userTexts(requests[1])).toContain(prompt)
  expect(loaded).toEqual([['user', 'Another pane won'], ['dshfiles-configured-agent', expect.stringContaining('was not applied')], ['user', prompt]])
})

it('keeps both human messages when an unprepared steer wins in the same native admission', async () => {
  const { requests, loaded } = await runFixture('same-step')
  expect(requests).toHaveLength(1)
  expect(userTexts(requests[0])).toEqual(['Another pane won', expect.stringContaining('was not applied'), prompt])
  expect(loaded).toEqual([['user', 'Another pane won'], ['dshfiles-configured-agent', expect.stringContaining('was not applied')], ['user', prompt]])
})

it('gives independently staged messages only their own introduction or recovery notice', async () => {
  const { requests, loaded } = await runFixture('both-staged')
  expect(requests).toHaveLength(1)
  expect(userTexts(requests[0])).toEqual(['Other agent intro', 'Another pane won', expect.stringContaining('@luna was not applied'), prompt])
  expect(loaded).toEqual([
    ['dshfiles-configured-agent', 'Other agent intro'], ['user', 'Another pane won'],
    ['dshfiles-configured-agent', expect.stringContaining('@luna was not applied')], ['user', prompt],
  ])
})
