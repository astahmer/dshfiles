import { afterEach, describe, expect, it, vi } from 'vitest'
import { Agents, type Agent } from './agent.js'
import { ComposerAgentModels, type ComposerModelRoute } from './composer-agent-models.js'
import type { AgentModelSelection } from './dispatch.js'

const agent = (handle: string, overrides: Partial<Agent> = {}): Agent => ({ ...Agents.builtIn(0), handle, name: handle, builtIn: false, ...overrides })
const opus = agent('lead', { route: { provider: 'anthropic', model: 'claude-opus-5-5' } })
const gpt = agent('reviewer', { route: { provider: 'openai', model: 'gpt-6', reasoningEffort: 'high' } })
const routeless = agent('plain')

/** The draft's model, as the session controller's `stageModel` keeps it. */
const draft = () => {
  let model: ComposerModelRoute | undefined
  const applyModel = vi.fn(async ({ sessionId: _sessionId, ...route }: AgentModelSelection) => {
    model = route
    return null
  })
  return {
    applyModel,
    pickManually: (route: ComposerModelRoute) => {
      model = route
    },
    model: () => model,
  }
}

afterEach(() => {
  ComposerAgentModels.set('s1', null)
  vi.restoreAllMocks()
})

describe("a new thread's model follows the agent picked in its chip", () => {
  it("shows the picked agent's model on the draft right away", async () => {
    const value = draft()
    value.pickManually({ provider: 'openai', model: 'gpt-5.6-sol' })
    await ComposerAgentModels.follow({ sessionId: 's1', agent: opus, applyModel: value.applyModel })
    expect(value.applyModel).toHaveBeenCalledExactlyOnceWith({ sessionId: 's1', provider: 'anthropic', model: 'claude-opus-5-5' })
    expect(value.model()).toEqual({ provider: 'anthropic', model: 'claude-opus-5-5' })
  })

  it('a model picked before the agent does not count: the agent model is not a manual pick', async () => {
    const value = draft()
    value.pickManually({ provider: 'openai', model: 'gpt-5.6-sol' })
    expect(ComposerAgentModels.manual('s1', value.model())).toBe(true)
    await ComposerAgentModels.follow({ sessionId: 's1', agent: opus, applyModel: value.applyModel })
    expect(ComposerAgentModels.manual('s1', value.model())).toBe(false)
  })

  it('a model picked after the agent is the person’s and stays', async () => {
    const value = draft()
    await ComposerAgentModels.follow({ sessionId: 's1', agent: opus, applyModel: value.applyModel })
    value.pickManually({ provider: 'openai', model: 'gpt-5.6-sol' })
    expect(ComposerAgentModels.manual('s1', value.model())).toBe(true)
  })

  it('only a changed reasoning effort after the agent pick is a manual pick too', async () => {
    const value = draft()
    await ComposerAgentModels.follow({ sessionId: 's1', agent: gpt, applyModel: value.applyModel })
    expect(ComposerAgentModels.manual('s1', value.model())).toBe(false)
    value.pickManually({ provider: 'openai', model: 'gpt-6', reasoningEffort: 'low' })
    expect(ComposerAgentModels.manual('s1', value.model())).toBe(true)
  })

  it('a second agent pick replaces the first agent’s model', async () => {
    const value = draft()
    await ComposerAgentModels.follow({ sessionId: 's1', agent: opus, applyModel: value.applyModel })
    await ComposerAgentModels.follow({ sessionId: 's1', agent: gpt, applyModel: value.applyModel })
    expect(value.model()).toEqual({ provider: 'openai', model: 'gpt-6', reasoningEffort: 'high' })
    expect(ComposerAgentModels.manual('s1', value.model())).toBe(false)
  })

  it('an agent without its own route leaves the model alone', async () => {
    const value = draft()
    await ComposerAgentModels.follow({ sessionId: 's1', agent: routeless, applyModel: value.applyModel })
    expect(value.applyModel).not.toHaveBeenCalled()
    expect(value.model()).toBeUndefined()
  })

  it('a draft with no model of its own is never a manual pick', () => {
    expect(ComposerAgentModels.manual('s1', undefined)).toBe(false)
  })

  it('logs a failed selection instead of throwing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await ComposerAgentModels.follow({ sessionId: 's1', agent: opus, applyModel: async () => Promise.reject(new Error('Host down')) })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('kept its model for @lead until send: Host down'))
  })

  it('keeps the agent models of different drafts apart', async () => {
    const value = draft()
    await ComposerAgentModels.follow({ sessionId: 's1', agent: opus, applyModel: value.applyModel })
    expect(ComposerAgentModels.manual('s2', { provider: 'anthropic', model: 'claude-opus-5-5' })).toBe(true)
  })
})
