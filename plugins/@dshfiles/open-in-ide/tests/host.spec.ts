import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Loader } from '@deepseek-ai/cordis-plugin-loader'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { ConfigEditor } from '@deepseek-ai/dsh-config-editor'
import { SettingsForms } from '@deepseek-ai/dsh-settings'
import { createHostApiClient } from '@dshfiles/dshx/host'
import { createTestHost } from '@dshfiles/dshx/testing'
import { recordSpans } from '@dshfiles/dshx/tracing'
import { Effect, Layer } from 'effect'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openInIdeApi } from '../src/api.js'
import { createOpenInIdePlugin } from '../src/host.js'
import { Launcher, LaunchFailed } from '../src/open-in-ide.js'
import { OpenInIdeUi } from '../src/ui-model.js'

let folder: string

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'open-in-ide-'))
})

afterEach(async () => {
  await rm(folder, { recursive: true, force: true })
})

const mount = async (launcher: Layer.Layer<Launcher>) => {
  const host = await createTestHost()
  await host.ctx.plugin(Loader)
  await host.ctx.plugin(LocalSubprocessRuntime)
  new ConfigEditor(host.ctx)
  new SettingsForms(host.ctx)
  host.ctx.settings.describe = () => []
  await host.mount(createOpenInIdePlugin({ launcher }), { packageId: '@dshfiles/open-in-ide' })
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

describe('open-in-ide Host API', () => {
  it('opens the thread’s working directory in Rider when it did not move into a thread workspace', async () => {
    const launches: { application: string; path: string }[] = []
    const { host, client } = await mount(recording(launches))
    try {
      const opened = await client.open({ sessionId: 'session-a', path: folder })
      expect(opened).toEqual({ path: folder, source: 'working-directory', application: 'Rider' })
      expect(launches).toEqual([{ application: 'Rider', path: folder }])
      expect(await client.settings({})).toEqual({ application: 'Rider', headerButton: true })
    } finally {
      await host.dispose()
    }
  })

  it('refuses a folder that does not exist, and a call with no folder at all, without launching anything', async () => {
    const launches: { application: string; path: string }[] = []
    const { host, client } = await mount(recording(launches))
    try {
      await expect(client.open({ sessionId: 'session-a', path: join(folder, 'missing') })).rejects.toThrow(/is not a folder on this machine/u)
      await expect(client.target({})).rejects.toThrow(/no folder to open/u)
      expect(launches).toEqual([])
    } finally {
      await host.dispose()
    }
  })

  it('reports an application that does not open, with where to fix its name', async () => {
    const failing = Layer.succeed(
      Launcher,
      Launcher.of({ open: input => Effect.fail(new LaunchFailed({ application: input.application, detail: 'Unable to find application named Rider' })) }),
    )
    const { host, client } = await mount(failing)
    try {
      await expect(client.open({ path: folder })).rejects.toThrow(/Settings › dshfiles-open-in-ide/u)
    } finally {
      await host.dispose()
    }
  })

  it('records an open-in-ide open span', async () => {
    const recorder = recordSpans()
    const { host, client } = await mount(recording([]))
    try {
      await client.open({ path: folder })
      expect(recorder.span('open-in-ide open').attributes['open_in_ide.source']).toBe('working-directory')
    } finally {
      recorder.stop()
      await host.dispose()
    }
  })
})

describe('Open in labels', () => {
  it('names the application from its name or its .app path, and says when it opened a thread workspace', () => {
    expect(OpenInIdeUi.label('Rider')).toBe('Open in Rider')
    expect(OpenInIdeUi.label('/Applications/Visual Studio Code.app')).toBe('Open in Visual Studio Code')
    expect(OpenInIdeUi.opened({ path: '/w/app-threads/thread-ab12cd', source: 'thread-workspace', application: 'Rider' })).toBe(
      'Opened thread-ab12cd (thread workspace) in Rider',
    )
  })
})
