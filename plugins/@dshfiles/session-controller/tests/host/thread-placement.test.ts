import { SessionId } from '@deepseek-ai/dsh-session'
import { PluginApiError } from '@dshfiles/dshx/api'
import type { ApiHostInput } from '@dshfiles/dshx/api'
import { createHostApiClient, defineHost } from '@dshfiles/dshx/host'
import { createTestHost } from '@dshfiles/dshx/testing'
import { VcsProviders } from '@dshfiles/vcs-provider-port'
import { afterEach, expect, it } from 'vitest'
import type { SessionCommandController } from '../../src/native/commands.ts'
import { sessionControllerEffectPlugin } from '../../src/effect-runtime.ts'
import { sessionsApi } from '../../src/sessions-api.ts'
import { sessionsHost } from '../../src/sessions-host.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})
const contract = VcsProviders.contract('@test/placement-vcs')
type Provision = ApiHostInput<typeof contract.methods.provision>
const fixture = async (provision?: (input: Provision) => { workspaceId: string; isolated: boolean }, duringNativeCreate?: () => Promise<void>) => {
  const host = await createTestHost()
  cleanups.push(() => host.dispose())
  const created: Array<Parameters<SessionCommandController['create']>[0]> = []
  const prompts: string[] = []
  const provisioned: Provision[] = []
  const detected: string[] = []
  const renamed: Array<Parameters<SessionCommandController['rename']>[0]> = []
  const selected: Array<Parameters<SessionCommandController['selectModel']>[0]> = []
  host.ctx.provide('workspaceRegistry', { get: (id: string) => (id === 'project' ? { path: '/fixture/project' } : undefined) })
  host.ctx.provide('sessionController', {
    create: async (input: Parameters<SessionCommandController['create']>[0]) => {
      created.push(input)
      await duringNativeCreate?.()
      return { sessionId: SessionId('created') }
    },
    prompt: async () => {
      prompts.push('prompt')
      return { accepted: true }
    },
    rename: async (input: Parameters<SessionCommandController['rename']>[0]) => {
      renamed.push(input)
    },
    selectModel: async (input: Parameters<SessionCommandController['selectModel']>[0]) => {
      selected.push(input)
    },
  })
  if (provision !== undefined)
    await host.mount(
      defineHost({
        name: '@test/placement-vcs',
        apis: [
          contract.host({
            detect: ({ input }) => {
              detected.push(input.path)
              return { match: { vcs: 'jj', priority: 100, repoRoot: '/fixture/project', workspaceRoot: '/fixture/project', isolated: false } }
            },
            provision: ({ input }) => {
              provisioned.push(input)
              return provision(input)
            },
            threadsDirectories: () => ({ directories: [] }),
            snapshot: () => {
              throw new Error('unused')
            },
            restore: () => {
              throw new Error('unused')
            },
          }),
        ],
      }),
      { packageId: '@test/placement-vcs' },
    )
  await host.mount(defineHost({ ...sessionControllerEffectPlugin, name: '@dshfiles/session-controller', apis: [sessionsHost] }), {
    packageId: '@dshfiles/session-controller',
  })
  return { sessions: createHostApiClient(host.ctx, sessionsApi, '@test/caller'), created, prompts, provisioned, detected, renamed, selected }
}
it('keeps ordinary hello creation independent of VCS and preserves native create arguments', async () => {
  const f = await fixture(() => {
    throw new Error('VCS must not be touched')
  })
  await f.sessions.create({
    projectId: 'project',
    agentPreset: 'writer',
    prompt: 'hello',
    title: 'Plain chat',
    model: { provider: 'test', model: 'model', reasoningEffort: 'low' },
  })
  expect(f.detected).toEqual([])
  expect(f.provisioned).toEqual([])
  expect(f.created).toEqual([{ workspaceId: 'project', agentPreset: 'writer' }])
  expect(f.prompts).toEqual(['prompt'])
  expect(f.renamed).toEqual([{ sessionId: 'created', title: 'Plain chat' }])
  expect(f.selected).toEqual([{ sessionId: 'created', provider: 'test', model: 'model', reasoningEffort: 'low' }])
})
it('keeps explicit existing cwd placement independent of any provider', async () => {
  const f = await fixture()
  await f.sessions.create({ cwd: '/plain/folder', placement: { kind: 'existing' } })
  expect(f.created).toEqual([{ cwd: '/plain/folder' }])
})
it('refuses required isolation without a provider before creating or prompting', async () => {
  const f = await fixture()
  await expect(f.sessions.create({ projectId: 'project', placement: { kind: 'isolated' }, prompt: 'hello' })).rejects.toThrow('No available workspace provider')
  expect(f.created).toEqual([])
  expect(f.prompts).toEqual([])
})
it('passes the exact project and base to the provider and creates only in its isolated workspace', async () => {
  const f = await fixture(() => ({ workspaceId: 'isolated', isolated: true }))
  await f.sessions.create({ projectId: 'project', placement: { kind: 'isolated', base: 'topic/exact' }, prompt: 'hello' })
  expect(f.provisioned).toEqual([{ workspaceId: 'project', isolate: true, base: 'topic/exact' }])
  expect(f.created).toEqual([{ workspaceId: 'isolated' }])
})
it('preserves a conflicted bookmark refusal and never falls back to shared creation', async () => {
  const f = await fixture(() => {
    throw new PluginApiError('The bookmark main is conflicted; choose an exact revision and retry.', { code: 'destination-rejected' })
  })
  await expect(f.sessions.create({ projectId: 'project', placement: { kind: 'isolated', base: 'main' } })).rejects.toThrow('bookmark main is conflicted')
  expect(f.created).toEqual([])
})
it('refuses a provider that returns an unisolated checkout', async () => {
  const f = await fixture(() => ({ workspaceId: 'project', isolated: false }))
  await expect(f.sessions.create({ projectId: 'project', placement: { kind: 'isolated' } })).rejects.toThrow('did not create an isolated workspace')
  expect(f.created).toEqual([])
})
it('does not create after cancellation during provisioning even if the provider returns success', async () => {
  const abort = new AbortController()
  const f = await fixture(() => {
    abort.abort()
    return { workspaceId: 'late', isolated: true }
  })
  await expect(f.sessions.create({ projectId: 'project', placement: { kind: 'isolated' }, prompt: 'hello' }, { signal: abort.signal })).rejects.toBeDefined()
  expect(f.created).toEqual([])
  expect(f.prompts).toEqual([])
})
it('characterizes the residual native-create boundary rather than promising cancellation after native entry', async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const minted = Promise.withResolvers<void>()
  const abort = new AbortController()
  const f = await fixture(undefined, async () => {
    entered.resolve()
    await release.promise
    minted.resolve()
  })
  const response = f.sessions.create({ cwd: '/plain' }, { signal: abort.signal }).catch(() => undefined)
  await entered.promise
  abort.abort()
  release.resolve()
  await minted.promise
  await response
  expect(f.created).toHaveLength(1)
  expect(f.detected).toEqual([])
})

it('does not discover or provision for a request already cancelled', async () => {
  const abort = new AbortController()
  abort.abort()
  const f = await fixture(() => ({ workspaceId: 'never', isolated: true }))
  await expect(f.sessions.create({ projectId: 'project', placement: { kind: 'isolated' } }, { signal: abort.signal })).rejects.toBeDefined()
  expect(f.detected).toEqual([])
  expect(f.created).toEqual([])
})
