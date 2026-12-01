import { pondResolution, type PondMessage, type PondStatus } from './pond-protocol.js'
import PondWorker from './pond-worker.ts?worker&inline'

/** A decorative layer only: no pointer, scroll or keyboard listeners, and one worker for the whole workbench. */
export class PondStage {
  readonly #element: HTMLElement
  readonly #resting: string
  #worker: Worker | undefined
  #canvas: HTMLCanvasElement | undefined
  #size = ''
  #fps = 0
  #failed = false

  constructor(element: HTMLElement) {
    this.#element = element
    this.#resting = element.style.backgroundImage
  }

  update(enabled: boolean, fps: number): void {
    if (!enabled) {
      this.dispose()
      return
    }
    if (this.#failed || (this.#worker === undefined && fps === 0)) return
    const view = this.#element.ownerDocument.defaultView
    if (view === null) return
    try {
      if (this.#worker === undefined) this.#start()
      const canvas = this.#canvas
      if (canvas === undefined) return
      if (fps > 0) {
        const box = this.#element.getBoundingClientRect()
        const [width, height] = pondResolution(view.innerWidth, view.innerHeight)
        const size = `${width}:${height}:${view.innerWidth}:${view.innerHeight}:${box.left}:${box.top}`
        if (size !== this.#size) {
          this.#size = size
          // Align with the viewport-fixed still, once for all split conversations.
          Object.assign(canvas.style, { left: `${-box.left}px`, top: `${-box.top}px`, width: `${view.innerWidth}px`, height: `${view.innerHeight}px` })
          this.#post({ type: 'size', width, height })
        }
      }
      if (this.#fps !== fps) {
        this.#fps = fps
        this.#post({ type: 'rate', fps })
      }
    } catch {
      this.#fallback()
    }
  }

  #start(): void {
    const canvas = this.#element.ownerDocument.createElement('canvas')
    const offscreen = canvas.transferControlToOffscreen()
    canvas.style.cssText = 'position:absolute;display:none'
    const worker = new PondWorker({ name: 'dshfiles-koi-pond' })
    this.#worker = worker
    this.#canvas = canvas
    worker.onmessage = ({ data }: MessageEvent<PondStatus>) => {
      if (this.#worker !== worker) return
      if (data === 'unavailable') this.#fallback()
      else {
        canvas.style.display = 'block'
        this.#element.style.backgroundImage = 'none'
      }
    }
    worker.onerror = event => {
      event.preventDefault()
      if (this.#worker === worker) this.#fallback()
    }
    this.#element.append(canvas)
    this.#post({ type: 'canvas', canvas: offscreen }, [offscreen])
  }

  #post(message: PondMessage, transfer: Transferable[] = []): void {
    this.#worker?.postMessage(message, transfer)
  }

  #fallback(): void {
    this.#failed = true
    this.dispose()
  }

  dispose(): void {
    if (this.#worker === undefined) return
    this.#worker.terminate()
    this.#worker = undefined
    this.#canvas?.remove()
    this.#canvas = undefined
    this.#element.style.backgroundImage = this.#resting
    this.#size = ''
    this.#fps = 0
  }
}
