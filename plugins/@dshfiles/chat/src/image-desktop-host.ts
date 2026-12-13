import { createHash, randomUUID } from 'node:crypto'
import { basename, extname, isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-api-workspace-files'
import type {} from '@deepseek-ai/dsh-fs'
import { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-user-approval'
import type {} from '@dshfiles/session-source-port'
import { PluginApiError } from '@dshfiles/dshx/api'
import {
  CURRENT_IMAGE_LIMIT,
  IMAGE_DESKTOP_TOOL,
  imageDesktopApi,
  type CurrentImagePreview,
  type CurrentImageSource,
  type ImageDesktopTarget,
} from './image-desktop-api.ts'

const refusal = 'The original is not a verified image in this Host’s workspace. Preview the image here or open the original on its owning desktop.'
const changed = 'The original or its default app changed. Reopen Image actions and confirm the current file.'

/** Native program discovery and launch stay in SessionController; Chat proves the file and its owner. */
async function withLocalSession<T>(
  ctx: Context,
  session: string,
  signal: AbortSignal,
  use: (owned: LocalSession, hasRemoteOwner: () => boolean) => Promise<T>,
) {
  const id = SessionId(session)
  const sources = ctx.get('sessionSources')
  const hasRemoteOwner = () => sources?.ownerOf(id) !== undefined
  if (hasRemoteOwner()) return { status: 'remote' } as const
  // A mirrored Session has a browser binding, not a Session in this Host’s own registry or persistence.
  const query = ctx.get('sessionQuery')
  if (query === undefined) return { status: 'no-original' } as const
  const cut = await query.observeSession(id, { signal, projectionMode: 'none' }).catch((error: unknown) => {
    signal.throwIfAborted()
    if (error instanceof Error && 'code' in error && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') return undefined
    throw error
  })
  if (cut === undefined) return { status: 'no-original' } as const
  try {
    if (hasRemoteOwner()) return { status: 'remote' } as const
    if (cut.header.cwd === undefined || cut.header.id !== session) return { status: 'no-original' } as const
    return await use(cut, hasRemoteOwner)
  } finally {
    cut[Symbol.dispose]()
  }
}

type LocalSession = Awaited<ReturnType<Context['sessionQuery']['observeSession']>>

function resultPath(owned: LocalSession, seq: number): string | undefined {
  // An inherited result belongs to the parent’s workspace, not the fork’s.
  const events = owned.events
  const result = events[seq]
  if (
    seq < owned.inheritedEventCount ||
    result?.type !== 'tool/result' ||
    result.data.message.isError === true ||
    !result.data.message.content.some(block => block.type === 'image')
  )
    return undefined
  const { meta, turn, step, message } = result.data
  if (typeof meta !== 'object' || meta === null || !('path' in meta) || typeof meta.path !== 'string' || !isAbsolute(meta.path)) return undefined
  // Verify the result’s paired tool call, rather than trusting a path in an arbitrary tool's presentation metadata.
  let isImageRead = false
  for (let index = seq - 1; index >= owned.inheritedEventCount; index -= 1) {
    const event = events[index]
    if (event?.type === 'turn/start' || event?.type === 'step/start') break
    if (event?.type !== 'tool/call' || event.data.callId !== message.toolCallId) continue
    isImageRead = event.data.name === 'read_image' && event.data.turn === turn && event.data.step === step
    break
  }
  return isImageRead ? meta.path : undefined
}

async function localRaster(ctx: Context, cwd: string, path: string, signal: AbortSignal) {
  const fs = ctx.get('fs')
  if (fs === undefined || /[\u0000-\u001f\u007f]/u.test(path)) return undefined
  const options = { signal, cwd }
  const root = await fs.resolve(cwd, { signal })
  const target = await fs.resolve(path, options)
  const absolutePath = fs.processPath(target)
  if (!fs.contains(root, target) || !isAbsolute(absolutePath) || !imageExtension(absolutePath)) return undefined
  const mapped = fs.processPathFromHostPath(absolutePath)
  if (mapped === undefined || (await fs.resolve(mapped, options)).targetKey !== target.targetKey) return undefined
  if ((await fs.lstat(path, options, signal))?.type !== 'file') return undefined
  const info = await fs.stat(target, signal)
  return info?.type === 'file' ? { absolutePath, root: root.targetKey, target: target.targetKey, version: info.version, size: info.size } : undefined
}

type LocalRaster = NonNullable<Awaited<ReturnType<typeof localRaster>>>
const identityOf = (file: LocalRaster) => [file.absolutePath, file.root, file.target, file.version] as const
const sameRaster = (left: LocalRaster, right: LocalRaster | undefined) =>
  right !== undefined && JSON.stringify(identityOf(left)) === JSON.stringify(identityOf(right))
const receiptTtlMs = 10 * 60 * 1000
const hosts = new WeakMap<Context, { active: number; receipts: Map<string, { file: LocalRaster; session: string; createdAt: number; expires: number }> }>()
function hostState(ctx: Context) {
  const existing = hosts.get(ctx.root)
  if (existing !== undefined) return existing
  const state: NonNullable<ReturnType<typeof hosts.get>> = { active: 0, receipts: new Map() }
  hosts.set(ctx.root, state)
  return state
}

async function currentPreview(ctx: Context, input: { sessionId: string; source: CurrentImageSource }, includeImage: boolean, signal: AbortSignal) {
  const state = hostState(ctx)
  const { receipts } = state
  // Hold at most four capped read buffers on this Host. Receipts retain metadata only.
  if (state.active >= 4) return { status: 'no-original' } as const
  state.active += 1
  try {
    return await withLocalSession(ctx, input.sessionId, signal, async (owned, hasRemoteOwner) => {
      const workspaceFiles = ctx.get('workspaceFiles')
      const { cwd, id, createdAt } = owned.header
      const path = input.source.kind === 'file-link' ? input.source.path : resultPath(owned, input.source.resultSeq)
      if (workspaceFiles === undefined || cwd === undefined || path === undefined) return { status: 'no-original' } as const
      const before = await localRaster(ctx, cwd, path, signal)
      if (before === undefined || before.size === undefined || hasRemoteOwner()) return { status: 'no-original' } as const
      if (before.size > CURRENT_IMAGE_LIMIT) return { status: 'too-large' } as const
      const read = await workspaceFiles.readBytes(
        { sessionId: id, workspaceRoot: cwd },
        before.absolutePath,
        { range: { offset: 0, length: before.size + 1 } },
        signal,
      )
      const after = await localRaster(ctx, cwd, path, signal)
      signal.throwIfAborted()
      const mime = rasterMime(read.data, before.absolutePath)
      if (
        hasRemoteOwner() ||
        !sameRaster(before, after) ||
        read.absolutePath !== before.absolutePath ||
        read.version !== before.version ||
        read.offset !== 0 ||
        !read.eof ||
        read.bytes !== before.size ||
        read.data.length !== before.size ||
        mime === undefined
      )
        return { status: 'no-original' } as const
      const now = Date.now()
      for (const [key, value] of receipts) if (value.expires <= now) receipts.delete(key)
      const first = receipts.keys().next()
      if (receipts.size >= 128 && !first.done) receipts.delete(first.value)
      const receipt = randomUUID()
      receipts.set(receipt, { file: before, session: id, createdAt, expires: now + receiptTtlMs })
      return { status: 'available', receipt, ...(includeImage ? { image: { mime, base64: Buffer.from(read.data).toString('base64') } } : {}) } as const
    })
  } finally {
    state.active -= 1
  }
}

const resolveOriginal = (ctx: Context, input: ImageDesktopTarget, signal: AbortSignal) => {
  return withLocalSession(ctx, input.sessionId, signal, async ({ header }, hasRemoteOwner) => {
    const receipt = hostState(ctx).receipts.get(input.receipt)
    if (
      receipt === undefined ||
      receipt.expires <= Date.now() ||
      receipt.session !== header.id ||
      receipt.createdAt !== header.createdAt ||
      header.cwd === undefined
    )
      return { status: 'no-original' } as const
    const controller = ctx.get('sessionController')
    if (controller === undefined || !controller.workspaceDesktop().available) return { status: 'no-desktop' } as const
    const { absolutePath } = receipt.file
    if (!sameRaster(receipt.file, await localRaster(ctx, header.cwd, absolutePath, signal))) return { status: 'no-original' } as const
    let application: Awaited<ReturnType<Context['sessionController']['workspacePathApplications']>>[number] | undefined
    try {
      application = (await controller.workspacePathApplications({ path: absolutePath }, signal)).find(app => app.default)
    } catch (error) {
      // An unavailable association lookup does not disable reveal. A cancellation still wins.
      signal.throwIfAborted()
      if (!(error instanceof Error)) throw error
    }
    const unchanged = sameRaster(receipt.file, await localRaster(ctx, header.cwd, absolutePath, signal))
    signal.throwIfAborted()
    if (hasRemoteOwner()) return { status: 'remote' } as const
    if (!unchanged || receipt.expires <= Date.now()) return { status: 'no-original' } as const
    const stamp = createHash('sha256')
      .update(JSON.stringify([input.receipt, application?.id]))
      .digest('hex')
    return { status: 'available', absolutePath, application, stamp, controller } as const
  })
}

const imageExtension = (path: string) => ['.png', '.jpg', '.jpeg', '.gif', '.webp'].includes(extname(path).toLowerCase())

/** Never render active formats or dispatch a file by extension alone. */
type RasterMime = NonNullable<Extract<CurrentImagePreview, { status: 'available' }>['image']>['mime']
function rasterMime(data: Uint8Array, path: string): RasterMime | undefined {
  const bytes = Buffer.from(data.subarray(0, 12))
  switch (extname(path).toLowerCase()) {
    case '.png':
      return bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ? 'image/png' : undefined
    case '.jpg':
    case '.jpeg':
      return bytes.subarray(0, 3).toString('hex') === 'ffd8ff' ? 'image/jpeg' : undefined
    case '.gif':
      return ['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('latin1')) ? 'image/gif' : undefined
    case '.webp':
      return bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP' ? 'image/webp' : undefined
    default:
      return undefined
  }
}

export const imageDesktopHost = imageDesktopApi.host({
  previewCurrent: async ({ ctx, input, signal, caller, peer }) => {
    if (
      caller.kind === 'plugin' ||
      (caller.kind === 'client' && peer?.principal.kind !== 'owner') ||
      (caller.kind === 'agent' && caller.sessionId !== input.sessionId)
    )
      return { status: 'no-original' }
    return currentPreview(ctx, input, caller.kind === 'client', signal).catch(() => {
      signal.throwIfAborted()
      return { status: 'no-original' }
    })
  },
  inspect: async ({ ctx, input, signal, caller, peer }) => {
    if (
      caller.kind === 'plugin' ||
      (caller.kind === 'client' && peer?.principal.kind !== 'owner') ||
      (caller.kind === 'agent' && caller.sessionId !== input.sessionId)
    ) {
      return { status: 'no-original' }
    }
    const original = await resolveOriginal(ctx, input, signal)
    return original.status === 'available' ? { status: original.status, stamp: original.stamp, application: original.application?.name ?? null } : original
  },
  act: async ({ ctx, input, signal, caller, peer }) => {
    if (
      caller.kind === 'plugin' ||
      (caller.kind === 'client' && peer?.principal.kind !== 'owner') ||
      (caller.kind === 'agent' && caller.sessionId !== input.sessionId)
    )
      throw new PluginApiError(refusal, { code: 'image-original-unavailable' })
    const inspect = async () => {
      const original = await resolveOriginal(ctx, input, signal)
      if (original.status !== 'available') throw new PluginApiError(refusal, { code: 'image-original-unavailable' })
      if (original.stamp !== input.stamp) throw new PluginApiError(changed, { code: 'image-original-changed' })
      return original
    }
    let original = await inspect()
    if (caller.kind === 'agent') {
      const agent = ctx.get('agents')?.get(SessionId(input.sessionId))
      const approval = ctx.get('approval')
      if (
        agent === undefined ||
        approval === undefined ||
        (await approval.request({
          agent,
          toolName: IMAGE_DESKTOP_TOOL,
          signal,
          reason:
            input.action === 'reveal'
              ? `Reveal ${basename(original.absolutePath)} in its containing folder?`
              : `Open ${basename(original.absolutePath)} in ${original.application?.name ?? 'the default image app'}?`,
        })) !== 'allowed-once'
      )
        throw new PluginApiError('Desktop action was not approved. Use Image actions in Chat to try it yourself.', { code: 'desktop-action-not-approved' })
      original = await inspect()
    }
    signal.throwIfAborted()
    await original.controller.openWorkspacePath(
      input.action === 'reveal'
        ? { path: original.absolutePath, action: 'reveal' }
        : { path: original.absolutePath, ...(original.application === undefined ? {} : { application: original.application.id }) },
      signal,
    )
    return { action: input.action }
  },
})
