import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Loader } from '@deepseek-ai/cordis-plugin-loader'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { ConfigEditor } from '@deepseek-ai/dsh-config-editor'
import { SettingsForms } from '@deepseek-ai/dsh-settings'
import type { ApiCaller } from '@dshfiles/dshx/api'
import { createHostApiClient } from '@dshfiles/dshx/host'
import { createTestHost } from '@dshfiles/dshx/testing'
import { recordSpans } from '@dshfiles/dshx/tracing'
import { NodeFileSystem } from '@effect/platform-node'
import { Effect, Layer } from 'effect'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openInIdeApi } from '../src/api.js'
import { createOpenInIdePlugin, type OpenInIdePluginOptions } from '../src/host.js'
import { Launcher, LaunchFailed, LookupFailed, ThreadFolder, Threads, type TargetInput, type ThreadOwner } from '../src/open-in-ide.js'
import { OpenInIdeUi } from '../src/ui-model.js'

let folder: string

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'open-in-ide-'))
})

afterEach(async () => {
  await rm(folder, { recursive: true, force: true })
})

interface FakeThreads {
  readonly owners?: Readonly<Record<string, ThreadOwner>>
  readonly folders?: Readonly<Record<string, string>>
  readonly workspaces?: Readonly<Record<string, string>>
  /** Lookups that fail, as a broken jj-integration, multi-host or Session controller would. */
  readonly failing?: ReadonlyArray<'owner' | 'workingDirectory' | 'workspace'>
}

const fakeThreads = (fake: FakeThreads) => {
  const failing = (sessionId: string, lookup: 'owner' | 'workingDirectory' | 'workspace') =>
    fake.failing?.includes(lookup) === true ? Effect.fail(new LookupFailed({ sessionId, detail: `${lookup} failed in this test` })) : undefined
  return Layer.succeed(
    Threads,
    Threads.of({
      owner: sessionId => failing(sessionId, 'owner') ?? Effect.succeed(fake.owners?.[sessionId] ?? { kind: 'this-host' }),
      workingDirectory: sessionId => failing(sessionId, 'workingDirectory') ?? Effect.succeed(fake.folders?.[sessionId] ?? null),
      workspace: sessionId => failing(sessionId, 'workspace') ?? Effect.succeed(fake.workspaces?.[sessionId] ?? null),
    }),
  )
}

const mount = async (options: OpenInIdePluginOptions) => {
  const host = await createTestHost()
  await host.ctx.plugin(Loader)
  await host.ctx.plugin(LocalSubprocessRuntime)
  new ConfigEditor(host.ctx)
  new SettingsForms(host.ctx)
  host.ctx.settings.describe = () => []
  await host.mount(createOpenInIdePlugin(options), { packageId: '@dshfiles/open-in-ide' })
  return { host, client: createHostApiClient(host.ctx, openInIdeApi, '@test/open-in-ide') }
}

const recording = (launches: { application: string; path: string }[]) =>
  Layer.succeed(
    Launcher,
    Launcher.of({
      open: input =>
        Effect.sync(() => {
          launches.push(input)
        }),
    }),
  )

/** The folder resolution alone, as an agent or the browser calls it. */
const resolution = (fake: FakeThreads, input: TargetInput, caller: ApiCaller) =>
  ThreadFolder.use(folders => folders.resolve(input, caller)).pipe(
    Effect.provide(ThreadFolder.layer.pipe(Layer.provide(Layer.mergeAll(fakeThreads(fake), NodeFileSystem.layer)))),
  )
const resolve = (fake: FakeThreads, input: TargetInput, caller: ApiCaller) => Effect.runPromise(resolution(fake, input, caller))
const refusal = (fake: FakeThreads, input: TargetInput, caller: ApiCaller) => Effect.runPromise(Effect.flip(resolution(fake, input, caller)))

describe('open-in-ide Host API', () => {
  it('opens the thread’s working directory in Rider when it did not move into a thread workspace', async () => {
    const launches: { application: string; path: string }[] = []
    const { host, client } = await mount({ launcher: recording(launches), threads: fakeThreads({ folders: { 'session-a': folder } }) })
    try {
      const opened = await client.open({ sessionId: 'session-a' })
      expect(opened).toEqual({ path: folder, source: 'working-directory', application: 'Rider' })
      expect(launches).toEqual([{ application: 'Rider', path: folder }])
      expect(await client.settings({})).toEqual({ application: 'Rider', headerButton: true })
    } finally {
      await host.dispose()
    }
  })

  it('refuses a folder that does not exist, and a call with no folder at all, without launching anything', async () => {
    const launches: { application: string; path: string }[] = []
    const { host, client } = await mount({ launcher: recording(launches), threads: fakeThreads({}) })
    try {
      await expect(client.open({ path: join(folder, 'missing') })).rejects.toThrow(/is not a folder on this machine/u)
      await expect(client.target({})).rejects.toThrow(/Name the thread \(sessionId\) or the folder \(path\)/u)
      await expect(client.open({ sessionId: 'session-a', path: folder })).rejects.toThrow(/not both/u)
      await expect(client.open({ sessionId: 'session-unknown' })).rejects.toThrow(/This Host has no thread session-unknown/u)
      expect(launches).toEqual([])
    } finally {
      await host.dispose()
    }
  })

  it('refuses a thread another host runs, without launching anything on this one', async () => {
    const launches: { application: string; path: string }[] = []
    // The mirrored thread keeps its remote folder, and that path exists here too: it must still not open.
    const threads = fakeThreads({ owners: { 'session-remote': { kind: 'remote', runtimeId: 'studio-mac' } }, folders: { 'session-remote': folder } })
    const { host, client } = await mount({ launcher: recording(launches), threads })
    try {
      await expect(client.open({ sessionId: 'session-remote' })).rejects.toThrow(/runs on another host \(studio-mac\).*remote-host link/u)
      await expect(client.target({ sessionId: 'session-remote' })).rejects.toThrow(/runs on another host/u)
      expect(launches).toEqual([])
    } finally {
      await host.dispose()
    }
  })

  it('refuses to launch on a Host that is not macOS, naming the folder to open by hand', async () => {
    const { host, client } = await mount({ platform: 'linux', threads: fakeThreads({}) })
    try {
      await expect(client.open({ path: folder })).rejects.toThrow(/needs a macOS Host.*runs on linux/u)
    } finally {
      await host.dispose()
    }
  })

  it('reports an application that does not open, with where to fix its name', async () => {
    const failing = Layer.succeed(
      Launcher,
      Launcher.of({ open: input => Effect.fail(new LaunchFailed({ application: input.application, detail: 'Unable to find application named Rider' })) }),
    )
    const { host, client } = await mount({ launcher: failing, threads: fakeThreads({}) })
    try {
      await expect(client.open({ path: folder })).rejects.toThrow(/Settings › dshfiles-open-in-ide/u)
    } finally {
      await host.dispose()
    }
  })

  it('records an open-in-ide open span', async () => {
    const recorder = recordSpans()
    const { host, client } = await mount({ launcher: recording([]), threads: fakeThreads({}) })
    try {
      await client.open({ path: folder })
      expect(recorder.span('open-in-ide open').attributes['open_in_ide.source']).toBe('folder')
    } finally {
      recorder.stop()
      await host.dispose()
    }
  })
})

describe('which folder a thread works in', () => {
  const agentA: ApiCaller = { kind: 'agent', sessionId: 'session-a', cwd: '/nowhere/agent-a-project' }

  it('resolves a thread an agent names to that thread’s folder, never the calling agent’s', async () => {
    expect(await resolve({ folders: { 'session-b': folder } }, { sessionId: 'session-b' }, agentA)).toEqual({ path: folder, source: 'working-directory' })
    const unknown = await refusal({}, { sessionId: 'session-b' }, agentA)
    expect(unknown.message).toMatch(/This Host has no thread session-b/u)
    expect(unknown.message).not.toContain('agent-a-project')
  })

  it('opens the calling agent’s own folder when it names no thread', async () => {
    const own: ApiCaller = { kind: 'agent', sessionId: 'session-a', cwd: folder }
    // The Session controller is not consulted for the caller's own thread: a failing one changes nothing.
    expect(await resolve({ failing: ['workingDirectory'] }, {}, own)).toEqual({ path: folder, source: 'working-directory' })
    expect(await resolve({ failing: ['workingDirectory'] }, { sessionId: 'session-a' }, own)).toEqual({ path: folder, source: 'working-directory' })
  })

  it('opens the folder an agent names instead of its own thread’s folder or thread workspace', async () => {
    const own = await mkdtemp(join(tmpdir(), 'open-in-ide-agent-a-'))
    try {
      const agentInA: ApiCaller = { kind: 'agent', sessionId: 'session-a', cwd: own }
      const fake = { folders: { 'session-a': own }, workspaces: { 'session-a': own } }
      expect(await resolve(fake, { path: folder }, agentInA)).toEqual({ path: folder, source: 'folder' })
      // The browser sends the same path-only input and gets the same folder.
      expect(await resolve(fake, { path: folder }, { kind: 'client' })).toEqual({ path: folder, source: 'folder' })
      const missing = await refusal(fake, { path: join(folder, 'missing') }, agentInA)
      expect(missing.message).toMatch(/is not a folder on this machine/u)
      expect(missing.message).not.toContain(own)
    } finally {
      await rm(own, { recursive: true, force: true })
    }
  })

  it('prefers a thread workspace that exists over the working directory', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'open-in-ide-workspace-'))
    try {
      const fake = { folders: { 'session-b': folder }, workspaces: { 'session-b': workspace } }
      expect(await resolve(fake, { sessionId: 'session-b' }, agentA)).toEqual({ path: workspace, source: 'thread-workspace' })
      expect(await resolve(fake, { sessionId: 'session-b' }, { kind: 'client' })).toEqual({ path: workspace, source: 'thread-workspace' })
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it('refuses a failed lookup or a vanished thread workspace instead of opening the old project folder', async () => {
    const lookup = await refusal({ folders: { 'session-b': folder }, failing: ['workspace'] }, { sessionId: 'session-b' }, { kind: 'client' })
    expect(lookup._tag).toBe('LookupFailed')
    const owner = await refusal({ folders: { 'session-b': folder }, failing: ['owner'] }, { sessionId: 'session-b' }, { kind: 'client' })
    expect(owner._tag).toBe('LookupFailed')
    const vanished = await refusal(
      { folders: { 'session-b': folder }, workspaces: { 'session-b': join(folder, 'removed-thread-workspace') } },
      { sessionId: 'session-b' },
      { kind: 'client' },
    )
    expect(vanished.message).toMatch(/no longer exists.*jj_thread_isolate/u)
  })

  it('refuses a mirrored thread even when its remote folder also exists here', async () => {
    const remote = await refusal(
      { owners: { 'session-b': { kind: 'remote', runtimeId: 'studio-mac' } }, folders: { 'session-b': folder } },
      { sessionId: 'session-b' },
      { kind: 'client' },
    )
    expect(remote._tag).toBe('RemoteThread')
  })
})

describe('Open in labels', () => {
  it('names the application from its name or its .app path, and says when it opened a thread workspace', () => {
    expect(OpenInIdeUi.label('Rider')).toBe('Open in Rider')
    expect(OpenInIdeUi.label('/Applications/Visual Studio Code.app')).toBe('Open in Visual Studio Code')
    expect(OpenInIdeUi.paletteLabel).toBe('Open thread in IDE')
    expect(OpenInIdeUi.opened({ path: '/w/app-threads/thread-ab12cd', source: 'thread-workspace', application: 'Rider' })).toBe(
      'Opened thread-ab12cd (thread workspace) in Rider',
    )
  })
})
