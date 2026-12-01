export type PondMessage =
  | { readonly type: 'canvas'; readonly canvas: OffscreenCanvas }
  | { readonly type: 'size'; readonly width: number; readonly height: number }
  | { readonly type: 'rate'; readonly fps: number }

export type PondStatus = 'ready' | 'unavailable'

/** A background is not a full-resolution game: bound the canvas and render targets, including on HiDPI. */
export function pondResolution(width: number, height: number): readonly [number, number] {
  const scale = Math.min(1, 1440 / Math.max(width, height), Math.sqrt(900_000 / (width * height)))
  return [Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(height * scale))]
}
