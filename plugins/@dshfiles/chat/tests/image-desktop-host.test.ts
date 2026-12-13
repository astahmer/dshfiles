import { createRequire } from 'node:module'
import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import { createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { createTestHost } from '@dshfiles/dshx/testing'
import { expect, it, vi } from 'vitest'
import { CURRENT_IMAGE_LIMIT } from '../src/image-desktop-api.ts'
import { imageDesktopHost } from '../src/image-desktop-host.ts'

const packageId = '@dshfiles/chat'
const apiId = 'chat-image-desktop'
const sessionId = SessionId('session-image-actions-test')
const resultSeq = SessionSeq(2)
const historySource = { kind: 'read-image', resultSeq } as const
const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02])

it('routes registered tools and browser API through the same verified original and native approval', async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'gallery-chat-test-'))
  const host = await createTestHost()
  try {
    const path = join(root, 'original.png')
    await writeFile(path, png)
    const require = createRequire(import.meta.url)
    const stock = createRequire(require.resolve('@deepseek-ai/dsh/package.json'))
    const { default: LocalFileSystem } = await import(pathToFileURL(stock.resolve('@deepseek-ai/dsh-fs-local')).href)
    await host.ctx.plugin(LocalFileSystem, { cwd: root })
    const header = { id: sessionId, cwd: root, createdAt: 1, version: 4, isSeeded: false }
    const agent = { id: sessionId, session: { header } }
    let badOwner = false
    let inherited = false
    let matchingCall = true
    let unknownOwner = false
    const fs = host.ctx.fs
    const readBytes = vi.fn<Context['workspaceFiles']['readBytes']>(async (_scope, path, options, signal) => {
      const target = await fs.resolve(path)
      const stat = await fs.stat(target, signal)
      if (stat?.size === undefined || options.range?.length === undefined) throw new Error('Expected a bounded read')
      const data = await fs.readByteRange(target, { offset: 0, length: options.range.length }, signal)
      return { absolutePath: fs.processPath(target), version: stat.version, bytes: stat.size, offset: 0, data, eof: true }
    })
    host.ctx.provide('workspaceFiles', { readBytes } as never)
    let recordedPath = path
    const callId = ToolCallId('read-original')
    const targetEvent = {
      type: 'tool/result',
      seq: resultSeq,
      time: 3,
      surfaceOp: 'append',
      data: {
        turn: 1,
        step: 1,
        meta: { path },
        message: createToolResultMessage({ callId, isError: false, content: [{ type: 'text', text: 'Image read' }] }),
      },
    }
    // Scene-specific stand-ins for the query registry, OS entry point, and human answerer; calls run through actual dshx dispatch.
    const events = () => [
      { type: 'step/start', seq: SessionSeq(0), time: 1, data: { turn: 1, step: 1 } },
      {
        type: 'tool/call',
        seq: SessionSeq(1),
        time: 2,
        data: { turn: 1, step: 1, name: matchingCall ? 'read_image' : 'other', callId, arguments: '{"file_path":"old-relative-name.png"}' },
      },
      {
        ...targetEvent,
        data: { ...targetEvent.data, meta: { path: recordedPath }, message: { ...targetEvent.data.message, content: [{ type: 'image' }] } },
      },
    ]
    const observeSession = vi.fn(async () => {
      if (unknownOwner) throw Object.assign(new Error('No local Session'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
      return { header, events: events(), inheritedEventCount: SessionLogOffset(inherited ? 3 : 0), [Symbol.dispose]: () => {} }
    })
    host.ctx.provide('sessionQuery', { observeSession } as never)
    host.ctx.provide('sessionSources', { ownerOf: () => (badOwner ? {} : undefined) } as never)
    host.ctx.provide('agents', { get: () => agent } as never)
    const approval = vi.fn(async () => 'allowed-once')
    host.ctx.provide('approval', { request: approval } as never)
    const launch = vi.fn(async () => ({ opened: true }))
    host.ctx.provide('sessionController', {
      workspaceDesktop: () => ({ available: true, fileManager: 'directory' }),
      workspacePathApplications: async () => [{ id: 'fixture-viewer', name: 'Fixture viewer', default: true }],
      openWorkspacePath: launch,
    } as never)
    await host.mount({ apis: [imageDesktopHost], setup() {} }, { packageId })

    const browser = async (method: string, input: Record<string, unknown>) =>
      (await host.connection.requestApi({ packageId, apiId, method, version: 1, input })).json()
    const prepare = (source: unknown = historySource, session = sessionId) =>
      host.runTool({
        name: 'chat_image_desktop_preview_current',
        arguments: { sessionId: session, source },
        agent: agent as never,
      })
    const linkReply = await browser('previewCurrent', { sessionId, source: { kind: 'file-link', path: 'original.png' } })
    expect(JSON.stringify(linkReply)).toContain(Buffer.from(png).toString('base64'))
    expect(readBytes).toHaveBeenCalledExactlyOnceWith(
      { sessionId, workspaceRoot: root },
      path,
      { range: { offset: 0, length: png.length + 1 } },
      expect.any(AbortSignal),
    )
    const prepared = await prepare()
    expect(prepared).toMatchObject({ isError: false, value: { status: 'available', receipt: expect.any(String) } })
    expect(prepared.value).not.toHaveProperty('image')
    const input = { sessionId, receipt: (prepared.value as { receipt: string }).receipt }
    const inspect = (patch = {}) => host.runTool({ name: 'chat_image_desktop_inspect', arguments: { ...input, ...patch }, agent: agent as never })
    const inspected = await inspect()
    expect(inspected, JSON.stringify(inspected)).toMatchObject({ isError: false, value: { status: 'available', application: 'Fixture viewer' } })
    const stamp = (inspected.value as { stamp: string }).stamp
    const run = (action: 'open' | 'reveal', extras = {}) =>
      host.runTool({
        name: 'chat_image_desktop_action',
        agent: agent as never,
        arguments: { ...input, action, stamp, ...extras },
      })
    expect(launch).not.toHaveBeenCalled()
    expect(await run('open')).toMatchObject({ isError: false, value: { action: 'open' } })
    expect(approval).toHaveBeenCalledOnce()
    expect(launch).toHaveBeenLastCalledWith({ path, application: 'fixture-viewer' }, expect.any(AbortSignal))
    const reveal = await host.connection.requestApi({ packageId, apiId, method: 'act', version: 1, input: { ...input, action: 'reveal', stamp } })
    expect(await reveal.json()).toMatchObject({ type: 'server-response' })
    expect(launch).toHaveBeenLastCalledWith({ path, action: 'reveal' }, expect.any(AbortSignal))
    expect(approval).toHaveBeenCalledOnce()

    const launchCount = launch.mock.calls.length
    expect(await run('open', { stamp: 'forged' })).toMatchObject({ isError: true })
    expect(await run('open', { application: 'unregistered.desktop' })).toMatchObject({ isError: true })
    badOwner = true
    observeSession.mockClear()
    expect(await inspect()).toMatchObject({ isError: false, value: { status: 'remote' } })
    expect(observeSession).not.toHaveBeenCalled()
    expect(await run('open')).toMatchObject({ isError: true })
    badOwner = false
    unknownOwner = true
    expect(await inspect()).toMatchObject({ isError: false, value: { status: 'no-original' } })
    expect(await run('open')).toMatchObject({ isError: true })
    unknownOwner = false
    inherited = true
    expect(await prepare()).toMatchObject({ isError: false, value: { status: 'no-original' } })
    inherited = false
    matchingCall = false
    expect(await prepare()).toMatchObject({ isError: false, value: { status: 'no-original' } })
    matchingCall = true
    expect(await inspect({ receipt: 'forged' })).toMatchObject({ isError: false, value: { status: 'no-original' } })
    expect(await prepare(historySource, SessionId('other-session'))).toMatchObject({ isError: false, value: { status: 'no-original' } })
    const large = join(root, 'large.png')
    await writeFile(large, Buffer.alloc(CURRENT_IMAGE_LIMIT + 1))
    const beforeRefusals = readBytes.mock.calls.length
    expect(await prepare({ kind: 'file-link', path: large })).toMatchObject({ isError: false, value: { status: 'too-large' } })
    expect(await prepare({ kind: 'file-link', path: '../outside.png' })).toMatchObject({ isError: false, value: { status: 'no-original' } })
    expect(readBytes).toHaveBeenCalledTimes(beforeRefusals)
    const link = join(root, 'link.png')
    await symlink(path, link)
    recordedPath = link
    expect(await prepare()).toMatchObject({ isError: false, value: { status: 'no-original' } })
    recordedPath = path
    approval.mockResolvedValueOnce('rejected')
    expect(await run('reveal')).toMatchObject({ isError: true, error: { message: expect.stringContaining('not approved') } })
    approval.mockImplementationOnce(async () => {
      badOwner = true
      return 'allowed-once'
    })
    expect(await run('reveal')).toMatchObject({ isError: true })
    badOwner = false
    approval.mockImplementationOnce(async () => {
      await writeFile(path, Uint8Array.from([...png, 3]))
      return 'allowed-once'
    })
    expect(await run('reveal')).toMatchObject({ isError: true })
    // A second inspection does not replace the receipt with the new version.
    expect(await inspect()).toMatchObject({ isError: false, value: { status: 'no-original' } })
    const read = readBytes.getMockImplementation()
    if (read === undefined) throw new Error('Missing test read implementation')
    readBytes.mockImplementationOnce(async (...args) => {
      const result = await read(...args)
      await writeFile(path, png)
      return result
    })
    expect(await prepare()).toMatchObject({ isError: false, value: { status: 'no-original' } })
    expect(launch).toHaveBeenCalledTimes(launchCount)
    const currentReceipt = async () => (await prepare()).value as { status: string; receipt: string }
    const oldest = await currentReceipt()
    let latest = oldest
    for (let index = 0; index < 128; index += 1) latest = await currentReceipt()
    expect(latest.status).toBe('available')
    expect(await inspect({ receipt: oldest.receipt })).toMatchObject({ value: { status: 'no-original' } })
    expect(await inspect({ receipt: latest.receipt })).toMatchObject({ value: { status: 'available' } })
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10 * 60 * 1000 + 1)
    try {
      expect(await inspect({ receipt: latest.receipt })).toMatchObject({ value: { status: 'no-original' } })
    } finally {
      clock.mockRestore()
    }
  } finally {
    await host.dispose()
    await rm(root, { recursive: true, force: true })
  }
})
