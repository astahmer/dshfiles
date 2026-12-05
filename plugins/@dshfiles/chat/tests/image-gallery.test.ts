import { describe, expect, it } from 'vitest'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import { ChatSettingsSchema } from '../src/chat-settings.ts'
import type { ChatGalleryImage, ImageGalleryNode } from '../src/native/chat/image-gallery.ts'
import { applyCurrentPreview, collectChatGalleryImages, readImageOrigin, selectChatImageGallery } from '../src/native/chat/image-gallery.ts'

const image = (turn: number, path: string, src: string, seq: number): ChatGalleryImage => ({
  turn,
  path,
  time: seq,
  resultSeq: seq,
  image: { src, alt: path, currentSource: { kind: 'read-image', resultSeq: seq } },
})

const resolvePath = (path: string): string => path.replace('/workspace/', '').replace(/^\.\//u, '')

const images = [
  image(4, '/workspace/first.png', 'image:first', 1),
  image(4, '/workspace/second.png', 'image:second', 2),
  image(5, '/workspace/third.png', 'image:third', 3),
]

const readImageCall = (path: string, turn: number, time: number): ImageGalleryNode => ({
  kind: 'tool-call',
  turn,
  data: {
    root: {
      phase: 'start',
      callId: `read-${path}`,
      name: 'read_image',
      argsRaw: JSON.stringify({ file_path: path }),
      args: PartialArguments.fromText(JSON.stringify({ file_path: path })),
      turn,
      step: 1,
      time,
      subCalls: [],
    },
  },
})

describe('Chat image gallery scope', () => {
  it('defaults to the current turn and accepts thread scope in saved Chat settings', () => {
    const settings = { performanceUsage: 'detailed', linkOpening: 'sidebar' } as const
    expect(ChatSettingsSchema(settings).imageGalleryScope).toBe('turn')
    expect(ChatSettingsSchema({ ...settings, imageGalleryScope: 'thread' }).imageGalleryScope).toBe('thread')
  })

  it('collects read_image paths in turn and chronological order', () => {
    const gallery = collectChatGalleryImages({
      nodes: [readImageCall('blue.png', 2, 20), readImageCall('red.png', 1, 10)],
      loadImage: async () => '',
      resolveImage: path => `file:${path}`,
    })

    expect(gallery.map(item => [item.turn, item.path, item.image.src])).toEqual([
      [1, 'red.png', 'file:red.png'],
      [2, 'blue.png', 'file:blue.png'],
    ])
  })

  it('starts on the clicked image and limits the default gallery to its turn', () => {
    const gallery = selectChatImageGallery({
      images,
      scope: 'turn',
      origin: { kind: 'tool', turn: 4, resultSeq: 2 },
      fallbackImage: { src: 'image:second', alt: 'second.png' },
    })

    expect(gallery.images.map(item => item.src)).toEqual(['image:first', 'image:second'])
    expect(gallery.initialIndex).toBe(1)
  })

  it('includes other loaded turns when thread scope is selected', () => {
    const gallery = selectChatImageGallery({
      images,
      scope: 'thread',
      origin: { kind: 'tool', turn: 4, resultSeq: 2 },
      fallbackImage: { src: 'image:second', alt: 'second.png' },
    })

    expect(gallery.images.map(item => item.src)).toEqual(['image:first', 'image:second', 'image:third'])
    expect(gallery.initialIndex).toBe(1)
  })

  it('selects the clicked result sequence even when a later Turn read the same pathname', () => {
    const path = '/workspace/same.png'
    const old = image(1, path, 'image:old', 5)
    const latest = image(2, path, 'image:new', 15)
    const read = (seq: number, children: readonly import('../src/native/contract/snapshot.ts').ToolCallBlock[] = []) => ({
      kind: 'tool-result' as const,
      seq,
      time: seq,
      callId: `call-${seq}`,
      name: 'read_image',
      args: PartialArguments.fromText('{"file_path":"same.png"}'),
      call: null,
      callTime: null,
      content: [],
      isError: false,
      meta: { path },
      subCalls: children,
    })
    const resultSeq = readImageOrigin(read(5), path, resolvePath)
    expect(resultSeq).toBe(5)
    expect(readImageOrigin(read(5, [read(15)]), path, resolvePath)).toBeUndefined()
    const fallbackImage = { src: 'image:link', alt: 'same.png' }
    const gallery = selectChatImageGallery({ images: [old, latest], scope: 'thread', origin: { kind: 'tool', turn: 1, resultSeq }, fallbackImage })
    expect(gallery.images[gallery.initialIndex]).toEqual(old.image)
    const missing = selectChatImageGallery({ images: [latest], scope: 'thread', origin: { kind: 'tool', turn: 1, resultSeq }, fallbackImage })
    expect(missing.images[missing.initialIndex]).toEqual(fallbackImage)
    const link = selectChatImageGallery({ images: [old, latest], scope: 'turn', origin: { kind: 'link', turn: 1 }, fallbackImage })
    expect(link.images).toEqual([old.image, fallbackImage])
    expect(link.images[link.initialIndex]?.currentSource).toBeUndefined()
  })

  it('keeps the saved attachment distinct from the exact prepared current bytes', () => {
    const saved = image(1, '/workspace/same.png', 'attachment:old', 5).image
    const prepared = applyCurrentPreview(saved, { status: 'available', receipt: 'fixture', image: { mime: 'image/png', base64: 'iVBORw==' } })
    expect(saved.current).toBeUndefined()
    expect(prepared).toMatchObject({ src: 'attachment:old', current: { receipt: 'fixture', src: 'data:image/png;base64,iVBORw==' } })
    expect(applyCurrentPreview(saved, { status: 'too-large' })).toEqual({ ...saved, currentFailure: 'too-large' })
  })

  it('keeps an unindexed opened image in the thread gallery', () => {
    const gallery = selectChatImageGallery({
      images,
      scope: 'thread',
      fallbackImage: { src: 'image:external', alt: 'external.png' },
    })

    expect(gallery.images.map(item => item.src)).toEqual(['image:first', 'image:second', 'image:third', 'image:external'])
    expect(gallery.initialIndex).toBe(3)
  })
})
