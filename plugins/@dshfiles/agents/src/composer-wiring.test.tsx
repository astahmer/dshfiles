import { Context, Service } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Agents } from './agent.js'
import { ComposerAgentModels } from './composer-agent-models.js'
import { createAgentMentionToneSource, createComposerAgentPorts } from './composer-wiring.js'
import type { ComposerAgentPorts } from './composer-agent-preparer.js'

/** Like the page's Remote: a Service, so `ctx.remote.agentPresets` resolves the `remote.agentPresets` service. */
class Remote extends Service {
  constructor(ctx: Context) {
    super(ctx, 'remote')
  }
}

const contexts: Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

/**
 * The agents client entry's services: a sibling plugin (the page's Host connection) provides `remote.agentPresets`, and
 * the entry does not inject it. Cordis resolves an uninjected service only from the consumer's own ancestors.
 */
/** The part of the owned session controller's `sessionDrafts` the composer ports read. */
interface DraftsDouble {
  readonly list: ReturnType<typeof createSnapshotStore<Record<string, { local: boolean; model?: { provider: string; model: string } }>>>
  readonly stageModel: (sessionId: string, model: { provider: string; model: string }) => boolean
  readonly stagePreset: () => boolean
}

const portsInClientEntry = async (
  select: (sessionId: string, preset: string) => Promise<{ ok: true } | { ok: false; error: { message: string } }>,
  sessionDrafts?: DraftsDouble,
) => {
  const root = new Context()
  contexts.push(root)
  await root
    .plugin({
      apply: (ctx: Context) => {
        new Remote(ctx)
        ctx.provide('remote.agentPresets', { select })
        ctx.provide('remote.session', {})
        ctx.provide('workspaces', { list: createSnapshotStore({ items: [] }) })
        if (sessionDrafts !== undefined) ctx.provide('sessionDrafts', sessionDrafts)
      },
    })
    .await()
  let ports: ComposerAgentPorts | undefined
  await root
    .plugin({
      inject: ['remote', 'remote.session', 'workspaces'],
      apply: (ctx: Context) => {
        ports = createComposerAgentPorts(ctx)
      },
    })
    .await()
  if (ports === undefined) throw new Error('the client entry never ran')
  return ports
}

describe('composer agent ports', () => {
  it('applies the agent preset through the preset Remote the client entry does not inject', async () => {
    const select = vi.fn(async () => ({ ok: true as const }))
    const ports = await portsInClientEntry(select)
    await expect(ports.applyPreset('session-1', 'standard')).resolves.toBeNull()
    expect(select).toHaveBeenCalledExactlyOnceWith('session-1', 'standard')
  })

  it("stages a picked agent's model on the local draft, and only a model picked afterwards counts as the person's", async () => {
    const list = createSnapshotStore<Record<string, { local: boolean; model?: { provider: string; model: string } }>>({
      's-new': { local: true, model: { provider: 'openai', model: 'gpt-5.6-sol' } },
    })
    const stageModel = vi.fn((sessionId: string, model: { provider: string; model: string }) => {
      list.set({ ...list.getSnapshot(), [sessionId]: { local: true, model } })
      return true
    })
    const ports = await portsInClientEntry(async () => ({ ok: true }), { list, stageModel, stagePreset: () => false })
    const lead = { ...Agents.builtIn(0), handle: 'lead', builtIn: false, route: { provider: 'anthropic', model: 'claude-opus-5-5' } }
    // A model picked before the agent: a manual pick until the agent replaces it.
    expect(ports.modelPicked('s-new')).toBe(true)
    await ComposerAgentModels.follow({ sessionId: 's-new', agent: lead, applyModel: ports.applyModel })
    expect(stageModel).toHaveBeenCalledExactlyOnceWith('s-new', { provider: 'anthropic', model: 'claude-opus-5-5' })
    expect(list.getSnapshot()['s-new']?.model).toEqual({ provider: 'anthropic', model: 'claude-opus-5-5' })
    expect(ports.modelPicked('s-new')).toBe(false)
    // A model picked after the agent stays.
    list.set({ 's-new': { local: true, model: { provider: 'openai', model: 'gpt-5.6-sol' } } })
    expect(ports.modelPicked('s-new')).toBe(true)
    // The send forgets the agent's model with the pick.
    list.set({ 's-new': { local: true, model: { provider: 'anthropic', model: 'claude-opus-5-5' } } })
    ports.clearChoice('s-new')
    expect(ports.modelPicked('s-new')).toBe(true)
  })
})

describe('agent mention colours', () => {
  it("answers rich-composer's mention tones with each agent's chosen slot, and null when the list did not load", async () => {
    const source = createAgentMentionToneSource(async () => [{ handle: 'luna', tone: 3 }, { handle: 'plain' }])
    expect(source.id).toBe('@dshfiles/agents.tones')
    await expect(source.load()).resolves.toEqual(new Map([['luna', 3]]))
    await expect(createAgentMentionToneSource(async () => null).load()).resolves.toBeNull()
  })
})
