/// <reference lib="webworker" />
import { hardwareRenderer } from './graphics.js'
import type { PondMessage, PondStatus } from './pond-protocol.js'
import { drawTop, drawUnder } from './vendor/koipond/draw.js'
import { createFish3D } from './vendor/koipond/fish3d.js'
import { createProps3D } from './vendor/koipond/props3d.js'
import { Pond } from './vendor/koipond/sim.js'
import { createStage } from './vendor/koipond/stage.js'
import type { WaterLook } from './vendor/koipond/water.js'

declare const self: DedicatedWorkerGlobalScope

// Upstream Natural look; slower rain keeps the water quiet behind text.
const NATURAL: WaterLook = {
  mode: 'color',
  palette: ['#000', '#000', '#000', '#000'],
  deep: '#062a33',
  shallow: '#175a56',
  tint: '#f2fbf8',
  pixel: 1,
  caustics: 0.45,
  waves: 0.8,
}
const STEP = 1 / 60

function painter(canvas: OffscreenCanvas) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, failIfMajorPerformanceCaveat: true, preserveDrawingBuffer: true })
  if (gl === null || !hardwareRenderer(gl) || gl.getExtension('EXT_color_buffer_float') === null) return undefined
  canvas.addEventListener('webglcontextlost', unavailable)
  const stage = createStage(canvas, gl)
  const under = new OffscreenCanvas(1, 1)
  const top = new OffscreenCanvas(1, 1)
  const uctx = under.getContext('2d')
  const tctx = top.getContext('2d')
  if (uctx === null || tctx === null) throw new Error('Offscreen 2D layers are unavailable')
  const fish = createFish3D(stage.renderer)
  const props = createProps3D(stage.renderer)
  let pond: Pond | undefined
  let accumulator = 0
  return (width: number, height: number, elapsed: number) => {
    if (under.width !== width || under.height !== height || pond === undefined) {
      stage.setSize(width, height)
      under.width = top.width = width
      under.height = top.height = height
    }
    if (pond === undefined) {
      pond = new Pond({ width, height, fish: 9, fishSize: 0.22, pads: 4, petals: 10, minnows: 3, seed: 7 })
      pond.rain = 0.2
      pond.style = 'natural'
      for (let i = 0; i < 90; i++) pond.step(STEP)
    } else if (pond.w !== width || pond.h !== height) pond.resize(width, height)
    accumulator += elapsed
    while (accumulator >= STEP) {
      pond.step(STEP)
      accumulator -= STEP
    }
    drawUnder(uctx, pond, 0.8, false)
    drawTop(tctx, pond, true)
    fish.render(pond, width, height)
    props.render(pond, width, height, [])
    stage.render({ under, top, pond, look: NATURAL, dpr: 1, fish: fish.texture, props: props.texture })
    if (gl.isContextLost()) throw new Error('Pond context lost')
  }
}

let draw: ReturnType<typeof painter> | undefined
let width = 0
let height = 0
let fps = 0
let timer: number | undefined
let last: number | undefined
let ready = false
const status = (value: PondStatus): void => self.postMessage(value)

function stop(): void {
  if (timer !== undefined) self.clearTimeout(timer)
  timer = undefined
  last = undefined
}

function unavailable(): void {
  stop()
  status('unavailable')
  // The page removes the canvas and terminates the worker, releasing the whole WebGL context and its resources.
}

function schedule(delay = 0): void {
  if (timer === undefined && fps > 0 && width > 0 && height > 0 && draw !== undefined) timer = self.setTimeout(frame, delay)
}

function frame(): void {
  timer = undefined
  if (fps === 0 || draw === undefined) return
  const now = performance.now()
  try {
    draw(width, height, last === undefined ? 0 : Math.min(0.1, (now - last) / 1000))
  } catch (error) {
    console.warn('Koi Pond could not draw a frame; using the still image.', error)
    unavailable()
    return
  }
  last = now
  if (!ready) {
    ready = true
    status('ready')
  }
  schedule(Math.max(0, 1000 / fps - (performance.now() - now)))
}

self.onmessage = ({ data }: MessageEvent<PondMessage>) => {
  switch (data.type) {
    case 'canvas':
      try {
        draw = painter(data.canvas)
      } catch (error) {
        console.warn('Koi Pond: using the still image.', error)
      }
      if (draw === undefined) {
        unavailable()
        return
      }
      break
    case 'size':
      width = data.width
      height = data.height
      break
    case 'rate':
      stop()
      fps = Math.min(30, data.fps)
      break
  }
  schedule()
}
