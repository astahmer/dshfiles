import type { MessageImageLoader } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { LightboxImage } from '@dshfiles/plugin-ui/components/image-lightbox'
import type { ImageGalleryScope } from '../../chat-settings.ts'
import type { CurrentImagePreview, CurrentImageSource } from '../../image-desktop-api.ts'
import type { ChatNodeDataMap, ChatNodeKind } from '../contract/chat-nodes.ts'
import type { ToolCallBlock, UserMessageNode } from '../contract/snapshot.ts'

export type ImageGalleryNodeKind = Extract<ChatNodeKind,
  'assistant-step' | 'user' | 'steering' | 'context' | 'turn-trigger' | 'tool-call'>

export type ImageGalleryNode = {
  [Kind in ImageGalleryNodeKind]: {
    readonly kind: Kind
    readonly turn: number
    readonly data: ChatNodeDataMap[Kind]
  }
}[ImageGalleryNodeKind]

type ChatContentBlock = UserMessageNode['content'][number]
type ChatImageAttachment = Extract<ChatContentBlock, { type: 'image' }>['attachment']

export interface ChatGalleryImage {
  readonly turn: number
  readonly path?: string
  readonly resultSeq?: number
  readonly time: number
  readonly image: ChatLightboxImage
  readonly load?: () => Promise<string>
}

export type ChatLightboxImage = LightboxImage & {
  readonly currentSource?: CurrentImageSource
  readonly current?: { readonly receipt: string; readonly src: string }
  readonly currentFailure?: 'remote' | 'no-original' | 'too-large'
}

/** The historical URL is kept separately and never inherits the current-file receipt. */
export function applyCurrentPreview(image: ChatLightboxImage, reply: CurrentImagePreview): ChatLightboxImage {
  const { current: _, currentFailure: __, ...saved } = image
  if (reply.status === 'available' && reply.image !== undefined) {
    return { ...saved, current: { receipt: reply.receipt, src: `data:${reply.image.mime};base64,${reply.image.base64}` } }
  }
  return { ...saved, currentFailure: reply.status === 'available' ? 'no-original' : reply.status }
}

export type ImageGalleryOrigin =
  | { readonly kind: 'tool'; readonly turn: number | undefined; readonly resultSeq: number | undefined }
  | { readonly kind: 'link'; readonly turn: number | undefined }

/** Stock tool trees share one path callback; a nested gesture cannot prove which block issued it. */
export function readImageOrigin(root: ToolCallBlock, path: string, resolve: (path: string) => string): number | undefined {
  if (!('kind' in root) || root.name !== 'read_image' || root.isError || root.subCalls.length !== 0) return undefined
  const recorded = recordedImagePath(root.meta) ?? root.args.text('file_path') ?? root.args.text('path')
  return recorded !== undefined && resolve(recorded) === resolve(path) ? root.seq : undefined
}

const recordedImagePath = (meta: unknown): string | undefined =>
  typeof meta === 'object' && meta !== null && 'path' in meta && typeof meta.path === 'string' ? meta.path : undefined

export interface ImageGallerySelection {
  readonly images: readonly ChatLightboxImage[]
  readonly initialIndex: number
  readonly loaders: readonly ((() => Promise<string>) | undefined)[]
}

const basename = (path: string): string => path.split(/[\\/]/u).at(-1) || path

const loadedImage = (input: {
  readonly attachment: ChatImageAttachment
  readonly path?: string
  readonly loadImage: MessageImageLoader
}): Pick<ChatGalleryImage, 'image' | 'load'> => {
  const src = input.loadImage.peek?.(input.attachment)
  return {
    image: { ...(src === undefined ? {} : { src }), alt: input.path === undefined ? 'Image' : basename(input.path) },
    load: () => input.loadImage(input.attachment),
  }
}

const appendContentImages = (input: {
  readonly content: readonly ChatContentBlock[]
  readonly turn: number
  readonly time: number
  readonly path?: string
  readonly loadImage: MessageImageLoader
  readonly output: ChatGalleryImage[]
}): void => {
  for (const block of input.content) {
    if (block.type !== 'image') continue
    input.output.push({
      turn: input.turn,
      time: input.time,
      ...input.path === undefined ? {} : { path: input.path },
      ...loadedImage({ attachment: block.attachment, ...(input.path === undefined ? {} : { path: input.path }), loadImage: input.loadImage }),
    })
  }
}

const appendToolImages = (input: {
  readonly block: ToolCallBlock
  readonly turn: number
  readonly loadImage: MessageImageLoader
  readonly resolveImage: (path: string) => string | undefined
  readonly output: ChatGalleryImage[]
}): void => {
  const block = input.block
  const result = 'kind' in block && block.kind === 'tool-result' ? block : undefined
  const image = result?.content.find(content => content.type === 'image')
  const recordedPath = block.name === 'read_image' && result?.isError === false && image !== undefined ? recordedImagePath(result.meta) : undefined
  const path = block.name === 'read_image' ? recordedPath ?? block.args.text('file_path') ?? block.args.text('path') : undefined
  if (path !== undefined && image !== undefined && result !== undefined) {
    const loaded = loadedImage({ attachment: image.attachment, path, loadImage: input.loadImage })
    const currentSource: CurrentImageSource | undefined = recordedPath === undefined ? undefined : { kind: 'read-image', resultSeq: result.seq }
    input.output.push({
      turn: input.turn,
      time: block.time,
      path,
      resultSeq: result.seq,
      ...loaded,
      image: { ...loaded.image, ...(currentSource === undefined ? {} : { currentSource }) },
    })
  } else if (path !== undefined) {
    const src = input.resolveImage(path)
    if (src !== undefined) input.output.push({ turn: input.turn, time: block.time, path,
      ...(result === undefined || result.isError ? {} : { resultSeq: result.seq }), image: { src, alt: basename(path) } })
  } else if ('kind' in block && block.kind === 'tool-result') {
    appendContentImages({
      content: block.content,
      turn: input.turn,
      time: block.time,
      loadImage: input.loadImage,
      output: input.output,
    })
  }
  for (const subCall of block.subCalls) {
    appendToolImages({
      block: subCall,
      turn: input.turn,
      loadImage: input.loadImage,
      resolveImage: input.resolveImage,
      output: input.output,
    })
  }
}

export const collectChatGalleryImages = (input: {
  readonly nodes: readonly ImageGalleryNode[]
  readonly loadImage: MessageImageLoader
  readonly resolveImage: (path: string) => string | undefined
}): readonly ChatGalleryImage[] => {
  const images: ChatGalleryImage[] = []
  for (const node of input.nodes) {
    if (node.kind === 'assistant-step') {
      for (const block of node.data.blocks) {
        if (block.kind !== 'image') continue
        images.push({
          turn: node.turn,
          time: node.data.time,
          ...loadedImage({ attachment: block.attachment, loadImage: input.loadImage }),
        })
      }
      continue
    }
    if (node.kind === 'user' || node.kind === 'steering' || node.kind === 'context' || node.kind === 'turn-trigger') {
      appendContentImages({
        content: node.data.content,
        turn: node.turn,
        time: node.data.time,
        loadImage: input.loadImage,
        output: images,
      })
      continue
    }
    appendToolImages({
      block: node.data.root,
      turn: node.turn,
      loadImage: input.loadImage,
      resolveImage: input.resolveImage,
      output: images,
    })
  }
  return images.sort((left, right) => left.time - right.time)
}

export const selectChatImageGallery = (input: {
  readonly images: readonly ChatGalleryImage[]
  readonly scope: ImageGalleryScope
  readonly origin?: ImageGalleryOrigin
  readonly fallbackImage: ChatLightboxImage
}): ImageGallerySelection => {
  const candidates = input.scope === 'thread' ? input.images : input.images.filter(image => image.turn === input.origin?.turn)
  const resultSeq = input.origin?.kind === 'tool' ? input.origin.resultSeq : undefined
  const selected = resultSeq === undefined ? -1 : candidates.findIndex(item => item.resultSeq === resultSeq)
  const images = candidates.map(item => item.image)
  const loaders = candidates.map(item => item.load)
  if (selected >= 0) return { images, initialIndex: selected, loaders }
  // The clicked link or an unmatched tool opener retains its own preview and never borrows another result’s authority.
  return { images: [...images, input.fallbackImage], initialIndex: images.length, loaders: [...loaders, undefined] }
}
