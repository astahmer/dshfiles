/**
 * Scope-addressed conversation send, cancel, and history orchestration.
 *
 * Scope addressing rides the cordis Service tracker: property access through
 * `ctx.conversation` rebinds `this.ctx` to the caller's context, so methods
 * read the session tag with `scopeOf`. Mutable state must remain reachable
 * through one property read; assignment through the tracker proxy and `#`
 * private fields bypass that rebinding.
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { createApiClient } from '@dshfiles/dshx/api/client'
import { multiHostApi } from '@dshfiles/multi-host/api'
// Type-only imports: a plugin-to-plugin value import is a bundle purity
// error, so scope resolution goes through the sessions service (scopeOf
// method) instead of the standalone helper.
import type {
  ISessions, PendingSubmissionRetirement, SessionFace,
} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-file-upload/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { FileAttachmentRef, ImageMediaType } from '@deepseek-ai/dsh-attachment'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ObservableSnapshot, SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {
  ComposerAttachment, ComposerFileAttachment, ComposerImageAttachment, DraftFileUpload,
  RemoteSessionWorkspaceOwnership,
} from './contract/slots.ts'
import type { QueueAction } from '@deepseek-ai/dsh-api-session-controller/types'
import type { MessageId } from '@deepseek-ai/dsh-llm/brand'
import type { ComposerBlocks } from './contract/composer-blocks.ts'
import type {
  DraftAttachmentId, DraftAttachmentSerializationResult, SessionInputResolver, SubmitAttachment, SubmitOutcome,
} from './contract/input.ts'
import type { InputSubmitMode } from './contract/composer-submission.ts'
import { startInteraction, startSpan } from '@dshfiles/dshx/tracing/client'
import type { BrowserSpan } from '@dshfiles/dshx/tracing/client'
import { TaskQueue } from '../file-upload-queue.ts'
import type { BeforeComposerPrompt } from '../composer-send.ts'
import { isImageMediaType } from './canonical-image-type.ts'
import { jpegComplete, jpegCopy, sniffImageType } from './image-bytes.ts'

const encodeBase64 = (bytes: Uint8Array): string => {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return btoa(binary)
}

/**
 * The outward conversation face (`ctx.conversation`): the scope-addressed
 * verbs and the input registry other plugins may reach — and exactly what a
 * test fake must supply.
 */
export interface IConversation {
  /** The per-session input machine registry (SessionInputResolver face). */
  readonly input: SessionInputResolver
  /**
   * The per-session composer-block registry: how a plugin the composer
   * cannot import makes a session's input inert with its own reason.
   */
  readonly blocks: ComposerBlocks
  /**
   * Send a prompt into the caller scope's session (queued turn).
   * @param text - prompt text, sent verbatim as one text block.
   * @returns completion; business failures reject (and land in promptError).
   */
  send(text: string): Promise<void>
  /**
   * Apply one edit, remove, or Steer operation to a pending queue occurrence.
   * @param itemId - agent-owned inbox occurrence identity.
   * @param action - requested queue operation.
   * @returns completion; converged QueueDock races resolve, while other failures reject.
   */
  updateQueue(itemId: MessageId, action: QueueAction): Promise<void>
  /**
   * Cancel the scoped session's in-flight turn while preserving its pending Queue.
   * @returns completion; failures reject as in send.
   */
  cancel(): Promise<void>
  /**
   * Pull one older history page for the scoped session.
   * @returns completion of the page pull.
   */
  loadOlder(): Promise<void>
}

/** Create one browser-only image draft descriptor; only its id enters input state. */
function browserDraftAttachment(file: File): ComposerImageAttachment {
  return {
    kind: 'image',
    id: randomUUID() as DraftAttachmentId,
    previewUrl: URL.createObjectURL(file),
    file,
  }
}

/**
 * Fill the draft's intrinsic dimensions once the browser parses the image
 * header (a metadata read off the preview URL, not a full decode). Failures
 * and non-browser runtimes leave them absent — consumers size those images
 * from CSS constraints instead. The descriptors stay registry-owned; submit
 * reads the dimensions into an immutable echo snapshot, so this late write
 * does not require a store notification.
 */
function probeDimensions(attachment: ComposerImageAttachment): void {
  if (typeof Image !== 'function') return
  const probe = new Image()
  probe.onload = () => {
    attachment.width = probe.naturalWidth
    attachment.height = probe.naturalHeight
  }
  probe.src = attachment.previewUrl
}

/** Give the echo one paint opportunity without letting a throttled frame clock block admission. */
function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        setTimeout(resolve, 0)
        return
      }
      let settled = false
      const finish = () => {
        if (settled) return
        settled = true
        clearTimeout(fallback)
        setTimeout(resolve, 0)
      }
      const fallback = setTimeout(finish, 100)
      requestAnimationFrame(finish)
    } else {
      setTimeout(resolve, 0)
    }
  })
}

/** Native canonical base64 of one browser image (FileReader data-URL encode; no main-thread byte loop). */
function base64ImageOf(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const url = reader.result as string
      resolve(url.slice(url.indexOf(',') + 1))
    }
    reader.onerror = () => {
      reject(reader.error ?? new Error('conversation: image read failed'))
    }
    reader.readAsDataURL(file)
  })
}

const IN_MEMORY_UPLOAD_LIMIT = 64 * 1024 * 1024

/**
 * The bytes to upload: an in-memory copy of a picked file up to 64 MiB. Android Chrome refuses to upload some
 * gallery picks straight from their file handle (net::ERR_UPLOAD_FILE_CHANGED) while it still reads them, so the
 * preview shows and every retry fails. Larger files keep streaming from disk.
 */
async function uploadBody(file: File): Promise<Blob> {
  if (file.size > IN_MEMORY_UPLOAD_LIMIT) return file
  return new Blob([await file.arrayBuffer()], { type: file.type })
}

/** A Host refusal of the image bytes themselves, which a re-encode can cure. */
const isUndecodableImage = (error: { readonly code: string; readonly details: unknown }): boolean => {
  if (error.code !== 'session/attachment-invalid' && error.code !== 'subagent/attachment-invalid') return false
  const details = error.details
  const reason = typeof details === 'object' && details !== null && 'reason' in details ? details.reason : undefined
  return reason === 'INVALID_IMAGE' || reason === 'IMAGE_TYPE_MISMATCH'
}

/** Unsupported browser-declared image type, localized by the UI boundary. */
export class UnsupportedImageMediaTypeError extends Error {
  /** Browser-declared MIME value, possibly empty. */
  readonly mediaType: string

  /** @param mediaType - Browser-declared MIME value, possibly empty. */
  constructor(mediaType: string) {
    super(`unsupported image media type: ${mediaType || '(empty)'}`)
    this.name = 'UnsupportedImageMediaTypeError'
    this.mediaType = mediaType
  }
}

/** Scope-addressed conversation service (root singleton, provided as `conversation`). */
export class ConversationController extends Service implements IConversation {
  /** The per-session input machine registry (SessionInputResolver face). */
  readonly input: SessionInputResolver
  /** The per-session composer-block registry. */
  readonly blocks: ComposerBlocks
  /** Live upload state per draft that uploads when added: every file draft and every uploaded image draft. */
  readonly fileUploads: SnapshotStore<Record<string, DraftFileUpload>> = createSnapshotStore<Record<string, DraftFileUpload>>({})
  private readonly draftAttachments = new Map<DraftAttachmentId, ComposerAttachment>()
  private readonly fileUploadOperations = new Map<DraftAttachmentId, {
    readonly controller: AbortController
    readonly done: Promise<void>
  }>()
  private readonly pendingFileUploads = new Set<Promise<void>>()
  private readonly fileUploadQueue: TaskQueue
  private readonly multiHost: ReturnType<typeof createApiClient<typeof multiHostApi.methods>>
  private readonly remoteWorkspaceOwnership = createSnapshotStore<Record<string, RemoteSessionWorkspaceOwnership>>({})
  private readonly remoteWorkspaceRequests = new Map<string, { readonly controller: AbortController; readonly promise: Promise<void> }>()

  /**
   * @param ctx - owning root context (the plugin apply context; the service
   * registers itself and follows that fiber's lifetime).
   * @param config - carries the SessionInputResolver and composer-block registry
   * constructed by the plugin apply (the same instances the slot inject
   * factories close over).
   */
  constructor(ctx: Context, config: {
    input: SessionInputResolver
    blocks: ComposerBlocks
    maxConcurrentFileUploads: number
  }) {
    super(ctx, 'conversation')
    this.input = config.input
    this.blocks = config.blocks
    this.fileUploadQueue = new TaskQueue(config.maxConcurrentFileUploads)
    this.multiHost = createApiClient(ctx, multiHostApi, '@dshfiles/multi-host')
    ctx.effect(() => async () => {
      const operations = [...this.fileUploadOperations.values()]
      for (const operation of operations) operation.controller.abort()
      for (const request of this.remoteWorkspaceRequests.values()) request.controller.abort()
      this.remoteWorkspaceRequests.clear()
      await Promise.allSettled([...this.pendingFileUploads])
      this.fileUploadOperations.clear()
      this.fileUploadQueue.clear()
      for (const attachment of this.draftAttachments.values()) {
        if (attachment.kind === 'image') revokePreview(attachment.previewUrl)
      }
      this.draftAttachments.clear()
      this.fileUploads.set({})
    }, 'conversation draft attachments')
  }

  remoteWorkspaceFor(sessionId: SessionId): ObservableSnapshot<RemoteSessionWorkspaceOwnership | undefined> {
    const key = String(sessionId)
    return {
      getSnapshot: () => this.remoteWorkspaceOwnership.getSnapshot()[key],
      subscribe: listener => this.remoteWorkspaceOwnership.subscribe(listener),
    }
  }

  resolveRemoteWorkspace(sessionId: SessionId): Promise<void> {
    const key = String(sessionId)
    if (this.remoteWorkspaceOwnership.getSnapshot()[key] !== undefined) return Promise.resolve()
    const existing = this.remoteWorkspaceRequests.get(key)
    if (existing !== undefined) return existing.promise

    const controller = new AbortController()
    const promise = this.multiHost.sessionRuntime({ sessionId }, { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted || !result.ok) return
        this.remoteWorkspaceOwnership.update(state => {
          state[key] = result.runtimeId === null ? 'unconfirmed' : 'remote'
        })
      })
      .catch(() => undefined)
      .finally(() => {
        if (this.remoteWorkspaceRequests.get(key)?.controller === controller) {
          this.remoteWorkspaceRequests.delete(key)
        }
      })
    this.remoteWorkspaceRequests.set(key, { controller, promise })
    return promise
  }

  /**
   * Send a prompt into the scoped session. Business failures also land in the
   * session snapshot's promptError (object-layer state); the rejection here
   * exists for caller choreography (the composer restores the draft on it).
   * @param text - prompt text, sent verbatim as one text block.
   */
  async send(text: string): Promise<void> {
    const session = this.scopedSession('send')
    const result = await session.prompt([{ type: 'text', text }], 'queue')
    if (!result.ok) throw new Error(`conversation.send failed: ${result.error.code}: ${result.error.message}`)
  }

  /**
   * Submit ordered draft attachments with text through one host admission. A
   * local submission echo is registered first and enters the session snapshot
   * once the Host accepts the prompt; serialization and the prompt round-trip
   * start after the browser can paint the composer's sending state. The
   * outcome is success as soon as the Host accepts the prompt, which an Inbox
   * row carrying the request id can show before the receipt. The echo's
   * observed retirement seeds admitted image previews into the durable cache
   * and removes every attachment from the draft registry; an accepted prompt
   * whose echo retires unobserved also releases them. Until the Host accepts
   * the prompt, every attachment remains registered for the composer.
   * @param session - target session.
   * @param text - serialized prompt text.
   * @param attachmentIds - ordered draft-local attachment ids.
   * @param mode - queue or steer delivery selected by composer policy.
   * @param signal - optional cancellation for the complete Host admission.
   * @param accept - called inside the Session's acceptance, before the echo renders, so the composer settles with it.
   * @param beforePrompt - Host preparation bound to this prompt's request identity.
   * @returns the Host admission outcome; local attachment preparation failures reject.
   */
  async sendSession(
    session: SessionFace,
    text: string,
    attachmentIds: readonly DraftAttachmentId[],
    mode: InputSubmitMode,
    signal?: AbortSignal,
    accept?: () => void,
    beforePrompt?: readonly BeforeComposerPrompt[],
  ): Promise<SubmitOutcome> {
    const interaction = startInteraction('composer send', {
      attributes: { 'dshx.composer.mode': mode, 'dshx.composer.attachments': attachmentIds.length },
    })
    try {
      const outcome = await this.admitSession(session, text, attachmentIds, mode, signal, accept, beforePrompt)
      interaction.setAttribute('dshx.composer.outcome', outcome.kind)
      return outcome
    } catch (error) {
      interaction.recordFailure(error)
      throw error
    } finally {
      interaction.end()
    }
  }

  /** The submission itself; `sendSession` measures it from submit to Host admission. */
  private async admitSession(
    session: SessionFace,
    text: string,
    attachmentIds: readonly DraftAttachmentId[],
    mode: InputSubmitMode,
    signal?: AbortSignal,
    accept?: () => void,
    beforePrompt?: readonly BeforeComposerPrompt[],
  ): Promise<SubmitOutcome> {
    const attachments = this.resolveDraftAttachments(attachmentIds)
    if (attachments.length !== attachmentIds.length) {
      throw new Error('conversation.sendSession: one or more draft attachments are no longer available')
    }
    const uploads = this.fileUploads.getSnapshot()
    const uploadFor = (attachment: ComposerAttachment): Extract<DraftFileUpload, { status: 'ready' }> => {
      const upload = uploads[attachment.id]
      if (upload === undefined || upload.status !== 'ready') {
        throw new Error('conversation.sendSession: one or more files have not finished uploading')
      }
      return upload
    }
    // A file draft's upload always stores a file; only image drafts store an image.
    const storedFileOf = (attachment: ComposerFileAttachment): FileAttachmentRef =>
      (uploadFor(attachment) as Extract<DraftFileUpload, { readonly file: FileAttachmentRef }>).file
    // An image draft without an upload, such as a subagent continuation's, sends its bytes inline.
    const imageReceipts = new Map(attachments.flatMap(attachment => attachment.kind === 'image'
      && uploads[attachment.id] !== undefined ? [[attachment.id, uploadFor(attachment).receiptId] as const] : []))
    const pendingAttachments = attachments.map(attachment => attachment.kind === 'image'
      ? {
        type: 'image' as const,
        value: {
          previewUrl: attachment.previewUrl,
          ...(attachment.file.name === '' ? {} : { name: attachment.file.name }),
          ...(attachment.width === undefined ? {} : { width: attachment.width }),
          ...(attachment.height === undefined ? {} : { height: attachment.height }),
        },
      }
      : { type: 'file' as const, value: storedFileOf(attachment) })
    const serializeAttachments = (): Promise<Parameters<SessionFace['prompt']>[0]> => Promise.all(
      attachments.map(async (attachment) => {
        if (attachment.kind === 'file') return { type: 'file' as const, receiptId: uploadFor(attachment).receiptId }
        const receiptId = imageReceipts.get(attachment.id)
        return receiptId === undefined
          ? { type: 'image' as const, ...await this.encodeImage(attachment) }
          : { type: 'file' as const, receiptId }
      }),
    )
    // The composer owns the attachments until the Host accepts the prompt.
    const ownership = { accepted: false, retiredUnobserved: false }
    const acceptance = Promise.withResolvers<undefined>()
    const submission = session.beginSubmission({
      mode,
      text,
      attachments: pendingAttachments,
      onAccept: () => {
        ownership.accepted = true
        accept?.()
        acceptance.resolve(undefined)
      },
      onRetire: (settlement) => {
        if (settlement.reason === 'observed') this.settleSubmittedAttachments(session.sessionId, attachments, settlement)
        else if (ownership.accepted) this.releaseDraftAttachments(attachments)
        else ownership.retiredUnobserved = true
      },
    })
    let content: Parameters<SessionFace['prompt']>[0]
    try {
      await nextPaint()
      const uploaded = await serializeAttachments()
      content = [...uploaded, ...(text === '' ? [] : [{ type: 'text' as const, text }])]
      for (const prepare of beforePrompt ?? []) {
        signal?.throwIfAborted()
        await prepare(signal === undefined ? { requestId: submission.requestId } : { requestId: submission.requestId, signal })
      }
      signal?.throwIfAborted()
    } catch (error) {
      submission.abandon()
      throw error
    }
    // An Inbox row can show the acceptance before the receipt; a receipt that fails afterwards changes
    // nothing here because the Host already holds the message.
    const result = await Promise.race([session.prompt(content, mode, signal, submission.requestId), acceptance.promise])
    if (result !== undefined && !result.ok) return { kind: 'error' }
    ownership.accepted = true
    // An accepted prompt whose echo already retired unobserved, as when its queue entry was removed.
    if (ownership.retiredUnobserved) this.releaseDraftAttachments(attachments)
    return { kind: 'success' }
  }

  /**
   * Create runtime-only draft attachments. Files whose browser MIME is an
   * accepted image type become image drafts with an object URL preview; every
   * other file becomes a file draft. A file draft's background upload starts
   * immediately, and so does an image draft's when `uploadImages` is set; the
   * upload remains owned by this service across Session navigation until
   * completion or explicit removal. An image draft without an upload sends its
   * bytes with the prompt.
   * @param sessionId - target Agent-scope identity.
   * @param files - browser files to register.
   * @param uploadImages - whether the Session accepts image uploads; a subagent continuation does not.
   * @returns ordered draft descriptors.
   */
  createDrafts(sessionId: SessionId, files: readonly File[], uploadImages: boolean): readonly ComposerAttachment[] {
    return files.map((file) => {
      if (isImageMediaType(file.type)) {
        const attachment = browserDraftAttachment(file)
        this.draftAttachments.set(attachment.id, attachment)
        probeDimensions(attachment)
        if (uploadImages) this.beginFileUpload(sessionId, attachment)
        return attachment
      }
      const attachment: ComposerFileAttachment = {
        kind: 'file',
        id: randomUUID() as DraftAttachmentId,
        file,
      }
      this.draftAttachments.set(attachment.id, attachment)
      this.beginFileUpload(sessionId, attachment)
      return attachment
    })
  }

  /**
   * Restart one failed file or image upload.
   * @param sessionId - target Agent-scope identity.
   * @param id - draft attachment id whose upload previously failed.
   */
  retryFileUpload(sessionId: SessionId, id: DraftAttachmentId): void {
    const attachment = this.draftAttachments.get(id)
    if (attachment === undefined) return
    if (this.fileUploads.getSnapshot()[id]?.status !== 'error') return
    this.beginFileUpload(sessionId, attachment)
  }

  /**
   * Stage carried file and image drafts again for a new Session.
   * @param sessionId - target Agent-scope identity after a Workspace switch.
   * @param ids - carried draft attachment ids.
   * @param uploadImages - whether the target Session stages image uploads; an image draft otherwise sends inline.
   */
  rebindDraftFiles(sessionId: SessionId, ids: readonly DraftAttachmentId[], uploadImages: boolean): void {
    for (const id of ids) {
      const attachment = this.draftAttachments.get(id)
      if (attachment === undefined) continue
      if (attachment.kind === 'image' && !uploadImages) this.dropUpload(id)
      else this.beginFileUpload(sessionId, attachment)
    }
  }

  private beginFileUpload(sessionId: SessionId, attachment: ComposerAttachment): void {
    this.fileUploadOperations.get(attachment.id)?.controller.abort()
    const controller = new AbortController()
    // Picked files wait their turn as `queued`: the store never claims an upload started before a slot opened.
    this.fileUploads.update((draft) => {
      draft[attachment.id] = { status: 'queued' }
    })
    let settle!: () => void
    const done = new Promise<void>((resolve) => { settle = resolve })
    this.fileUploadOperations.set(attachment.id, { controller, done })
    this.pendingFileUploads.add(done)
    void done.then(() => { this.pendingFileUploads.delete(done) })
    const name = attachment.file.name === '' ? undefined : attachment.file.name
    const start = async (): Promise<void> => {
      // One span per upload, so a failure on a phone names its stage and cause (no file name or bytes).
      const span = startSpan('composer upload', {
        parent: null,
        attributes: {
          'dshx.upload.kind': attachment.kind,
          'dshx.upload.bytes': attachment.file.size,
          'dshx.upload.declared_type': attachment.file.type,
        },
      })
      const fail = (message: string, reason?: string): void => {
        span.setStatus('error', message.slice(0, 200))
        span.setAttributes({ 'dshx.upload.outcome': 'error', 'dshx.upload.error': message.slice(0, 200), ...(reason === undefined ? {} : { 'dshx.upload.reason': reason }) })
      }
      try {
        if (this.fileUploadOperations.get(attachment.id)?.controller !== controller) return
        this.fileUploads.update((draft) => {
          if (!(attachment.id in draft)) return
          draft[attachment.id] = { status: 'uploading', loaded: 0 }
        })
        if (controller.signal.aborted) return
        const onProgress = (progress: { readonly loaded: number; readonly total?: number }): void => {
          if (this.fileUploadOperations.get(attachment.id)?.controller !== controller) return
          this.fileUploads.update((draft) => {
            if (!(attachment.id in draft)) return
            draft[attachment.id] = {
              status: 'uploading',
              loaded: progress.loaded,
              ...(progress.total === undefined ? {} : { total: progress.total }),
            }
          })
        }
        // A New thread stays a local draft until its first content creates it on the Host; an upload sent before
        // that finds no Session (the Host answers before reading the body, so the browser sees a reset).
        await this.ctx.get('sessionDrafts')?.whenCreated(sessionId, controller.signal)
        span.addEvent('session ready')
        const ownership = await this.multiHost.sessionRuntime({ sessionId }, { signal: controller.signal })
        if (!ownership.ok) throw new Error(`${ownership.message} (${ownership.code})`)
        if (ownership.runtimeId !== null && attachment.kind === 'image') {
          // A remote runtime has no image staging verb: the image travels inline with the message.
          if (this.fileUploadOperations.get(attachment.id)?.controller === controller) this.forgetUpload(attachment.id)
          return
        }
        const result = ownership.runtimeId === null
          ? attachment.kind === 'image'
            ? await this.uploadImageBytes({
                sessionId, file: attachment.file, previewUrl: attachment.previewUrl, name, signal: controller.signal, onProgress, span,
              })
            : await this.ctx.fileUpload.upload(
                sessionId, await uploadBody(attachment.file), name, controller.signal, onProgress,
              )
          : await (async (runtimeId: string) => {
              const bytes = new Uint8Array(await attachment.file.arrayBuffer())
              controller.signal.throwIfAborted()
              const uploaded = await this.multiHost.sessionUploadFile(
                {
                  runtimeId,
                  sessionId,
                  data: encodeBase64(bytes),
                  ...(name === undefined ? {} : { name }),
                },
                { signal: controller.signal },
              )
              if (!uploaded.ok) throw new Error(`${uploaded.message} (${uploaded.code})`)
              onProgress({ loaded: attachment.file.size, total: attachment.file.size })
              return { ok: true as const, value: uploaded.value }
            })(ownership.runtimeId)
        if (result.ok) span.setAttribute('dshx.upload.outcome', 'ready')
        else fail(`${result.error.message} (${result.error.code})`, result.error.code === 'session/attachment-invalid' || result.error.code === 'subagent/attachment-invalid' ? result.error.details.reason : undefined)
        if (this.fileUploadOperations.get(attachment.id)?.controller !== controller) return
        this.fileUploads.update((draft) => {
          if (!(attachment.id in draft)) return
          if (result.ok) {
            draft[attachment.id] = 'file' in result.value
              ? { status: 'ready', receiptId: result.value.receiptId, file: result.value.file }
              : { status: 'ready', receiptId: result.value.receiptId }
            return
          }
          const { error } = result
          // A Host refusal keeps its reason: retrying the same bytes cannot succeed.
          draft[attachment.id] = error.code === 'session/attachment-invalid' || error.code === 'subagent/attachment-invalid'
            ? { status: 'error', message: error.message, reason: error.details.reason }
            : { status: 'error', message: error.message }
        })
      } catch (error) {
        if (controller.signal.aborted) span.setAttribute('dshx.upload.outcome', 'aborted')
        else fail(error instanceof Error ? `${error.name}: ${error.message}` : String(error))
        if (this.fileUploadOperations.get(attachment.id)?.controller !== controller) return
        this.fileUploads.update((draft) => {
          if (!(attachment.id in draft)) return
          draft[attachment.id] = {
            status: 'error',
            message: error instanceof Error ? error.message : String(error),
          }
        })
      } finally {
        span.end()
        if (this.fileUploadOperations.get(attachment.id)?.controller === controller) {
          this.fileUploadOperations.delete(attachment.id)
        }
      }
    }
    this.fileUploadQueue.push({ start, settle })
  }

  /**
   * Stage one image under the format its bytes really have. A phone gallery can label a HEIF photo as JPEG, and the
   * Host decodes strictly, so bytes it cannot admit travel as a JPEG this browser re-encodes instead.
   */
  private async uploadImageBytes(request: {
    readonly sessionId: SessionId
    readonly file: File
    readonly name: string | undefined
    readonly signal: AbortSignal
    readonly onProgress: (progress: { readonly loaded: number; readonly total?: number }) => void
    readonly span: BrowserSpan
    readonly previewUrl: string
  }) {
    const upload = (body: Blob, mediaType: ImageMediaType) =>
      this.ctx.fileUpload.uploadImage(request.sessionId, body, mediaType, request.name, request.signal, request.onProgress)
    const body = await uploadBody(request.file)
    const bytes = new Uint8Array(await body.arrayBuffer())
    const sniffed = sniffImageType(bytes)
    request.span.setAttributes({
      'dshx.upload.sniffed_type': sniffed ?? 'unknown',
      'dshx.upload.read_bytes': bytes.byteLength,
      ...(sniffed === 'image/jpeg' ? { 'dshx.upload.jpeg_complete': jpegComplete(bytes) } : {}),
    })
    request.signal.throwIfAborted()
    if (sniffed !== undefined) {
      const result = await upload(body, sniffed)
      if (result.ok || !isUndecodableImage(result.error)) return result
      request.span.addEvent('host refused original', { 'dshx.upload.error_code': result.error.code })
    }
    const jpeg = await jpegCopy({ file: request.file, previewUrl: request.previewUrl })
    request.span.setAttributes(jpeg.ok
      ? { 'dshx.upload.jpeg_retry': true, 'dshx.upload.jpeg_bytes': jpeg.blob.size, 'dshx.upload.jpeg_via': jpeg.via }
      : { 'dshx.upload.jpeg_retry': true, 'dshx.upload.jpeg_failure': jpeg.failure })
    request.signal.throwIfAborted()
    // Undecodable here too: the Host's refusal names the problem.
    if (!jpeg.ok) return upload(body, sniffed ?? imageMediaType(request.file.type))
    return upload(jpeg.blob, 'image/jpeg')
  }

  /**
   * Resolve ordered input-state ids to runtime-owned draft attachments.
   * @param ids - draft attachment ids.
   * @returns descriptors that remain live, in requested order.
   */
  resolveDraftAttachments(ids: readonly DraftAttachmentId[]): readonly ComposerAttachment[] {
    const attachments: ComposerAttachment[] = []
    for (const id of ids) {
      const attachment = this.draftAttachments.get(id)
      if (attachment !== undefined) attachments.push(attachment)
    }
    return attachments
  }

  /**
   * Serialize ordered draft attachments to command-submit wire payloads without
   * sending or releasing them. Images are encoded even when an upload already
   * stored them, because commands accept only file receipts; generic files cite
   * receipts from their completed background uploads and never reread browser bytes.
   * @param attachmentIds - ordered draft-local attachment ids.
   * @returns wire payloads in id order.
   */
  async serializeDraftAttachments(
    attachmentIds: readonly DraftAttachmentId[],
  ): Promise<DraftAttachmentSerializationResult> {
    const attachments = this.resolveDraftAttachments(attachmentIds)
    if (attachments.length !== attachmentIds.length) {
      throw new Error('conversation.serializeDraftAttachments: one or more draft attachments are no longer available')
    }
    const uploads = this.fileUploads.getSnapshot()
    return {
      attachments: await Promise.all(attachments.map(async (attachment) => {
        if (attachment.kind === 'image') return { type: 'image' as const, ...await this.encodeImage(attachment) }
        const upload = uploads[attachment.id]
        if (upload === undefined || upload.status !== 'ready') {
          throw new Error('conversation.serializeDraftAttachments: one or more files have not finished uploading')
        }
        return { type: 'file' as const, receiptId: upload.receiptId }
      })),
    }
  }

  /**
   * Release one browser-owned draft attachment, aborting its active upload.
   * @param id - draft attachment id.
   */
  releaseDraftAttachment(id: DraftAttachmentId): void {
    const attachment = this.draftAttachments.get(id)
    if (attachment === undefined) return
    this.draftAttachments.delete(id)
    if (attachment.kind === 'image') revokePreview(attachment.previewUrl)
    // The stored Host object stays durable; only the draft's upload state ends.
    this.dropUpload(id)
  }

  /** Abort one draft's active upload and drop its upload state. */
  private dropUpload(id: DraftAttachmentId): void {
    const operation = this.fileUploadOperations.get(id)
    this.fileUploadOperations.delete(id)
    operation?.controller.abort()
    this.forgetUpload(id)
  }

  /** Drop one draft's upload state. */
  private forgetUpload(id: DraftAttachmentId): void {
    const uploads = this.fileUploads.getSnapshot()
    if (!(id in uploads)) return
    this.fileUploads.set(Object.fromEntries(Object.entries(uploads).filter(([key]) => key !== id)))
  }

  /**
   * Release a set of browser-owned draft attachments.
   * @param attachments - descriptors to release.
   */
  releaseDraftAttachments(attachments: readonly ComposerAttachment[]): void {
    for (const attachment of attachments) this.releaseDraftAttachment(attachment.id)
  }

  /** Apply one operation to a pending queue occurrence. */
  async updateQueue(itemId: MessageId, action: QueueAction): Promise<void> {
    const session = this.scopedSession('updateQueue')
    const result = await session.updateQueue(itemId, action)
    if (!result.ok) {
      if (
        action.kind === 'steer'
        && (result.error.code === 'session/steer-unavailable' || result.error.code === 'session/queue-item-not-found')
      ) return
      throw new Error(`conversation.updateQueue failed: ${result.error.code}: ${result.error.message}`)
    }
  }

  /** Cancel the scoped session's in-flight turn while preserving Queue (failures land in promptError and reject, as in send). */
  async cancel(): Promise<void> {
    const session = this.scopedSession('cancel')
    const result = await session.cancel()
    if (!result.ok) throw new Error(`conversation.cancel failed: ${result.error.code}: ${result.error.message}`)
  }

  /** Pull one older history page for the scoped Session. */
  async loadOlder(): Promise<void> {
    await this.scopedSession('loadOlder').loadOlder()
  }

  /** Resolve the caller scope's session face or throw on root contexts. */
  private scopedSession(op: string): SessionFace {
    const id = this.scopeId(op)
    const binding = this.requireSessions().binding(id)
    if (binding === undefined) throw new Error(`conversation.${op}: session "${id}" resolved no binding`)
    return binding.session
  }

  /** Read the caller's session scope tag via the sessions service; root contexts fail loud. */
  private scopeId(op: string): SessionId {
    const id = this.requireSessions().scopeOf(this.ctx)
    if (id === undefined) {
      throw new Error(`conversation.${op} requires a session scope — address one via ctx.sessions.scope(id).conversation`)
    }
    return id
  }

  private requireSessions(): ISessions {
    // Strict ctx.get, not the injection proxy: the scope-addressed pattern
    // reads the service off whatever context the tracker rebound.
    const sessions = this.ctx.get('sessions')
    if (sessions === undefined) throw new Error('conversation: sessions service unavailable')
    return sessions
  }

  /**
   * Settle one submission's draft attachments when its echo is observed: each
   * file is released, and each image leaves the registry, handing its preview
   * URL to the durable image cache (seeded under the admitted reference so the
   * transcript node renders immediately while the cache reads canonical
   * bytes) or revoking it when the cache already holds that reference.
   */
  private settleSubmittedAttachments(
    sessionId: SessionId,
    attachments: readonly ComposerAttachment[],
    retirement: Extract<PendingSubmissionRetirement, { readonly reason: 'observed' }>,
  ): void {
    const uiConversation = this.ctx.get('uiConversation')
    let observedIndex = 0
    for (const attachment of attachments) {
      const live = this.draftAttachments.get(attachment.id)
      const ref = retirement.attachments[observedIndex++]
      if (live === undefined) continue
      if (attachment.kind === 'file') {
        this.releaseDraftAttachment(attachment.id)
        continue
      }
      this.draftAttachments.delete(attachment.id)
      this.forgetUpload(attachment.id)
      if (ref !== undefined && 'mediaType' in ref
        && uiConversation?.seedImageUrl(sessionId, ref, attachment.previewUrl) === true) continue
      revokePreview(attachment.previewUrl)
    }
  }

  /**
   * Canonical base64 wire form of one image sent inline (a remote runtime's thread, a subagent continuation). Inline
   * bytes get no staged retry, so bytes no Host admits (unknown format, a JPEG cut short) travel as the JPEG the
   * thumbnail decodes instead.
   */
  private async encodeImage(attachment: ComposerImageAttachment): Promise<Omit<Extract<SubmitAttachment, { type: 'image' }>, 'type'>> {
    const { file } = attachment
    const name = file.name === '' ? {} : { name: file.name }
    const bytes = new Uint8Array(await file.arrayBuffer())
    const sniffed = sniffImageType(bytes)
    if (sniffed !== undefined && (sniffed !== 'image/jpeg' || jpegComplete(bytes))) {
      return { mediaType: sniffed, data: await base64ImageOf(new Blob([bytes], { type: sniffed })), ...name }
    }
    const jpeg = await jpegCopy({ file, previewUrl: attachment.previewUrl })
    if (jpeg.ok) return { mediaType: 'image/jpeg', data: await base64ImageOf(jpeg.blob), ...name }
    return { mediaType: sniffed ?? imageMediaType(file.type), data: await base64ImageOf(file), ...name }
  }
}

function imageMediaType(value: string): ImageMediaType {
  switch (value) {
    case 'image/png':
    case 'image/jpeg':
    case 'image/webp':
    case 'image/gif':
      return value
    default:
      throw new UnsupportedImageMediaTypeError(value)
  }
}

function revokePreview(url: string): void {
  if (url.startsWith('blob:')) URL.revokeObjectURL(url)
}
