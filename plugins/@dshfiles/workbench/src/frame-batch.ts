type FrameScheduler = Pick<Window, 'requestAnimationFrame' | 'cancelAnimationFrame'>

/**
 * Runs a task that reads layout at most once per animation frame, however often it is requested before then. A read in
 * an event handler forces a layout while the DOM is still changing; in the frame it costs the layout the paint needs.
 */
export class FrameBatch {
  private frame: number | undefined = undefined
  private readonly view: FrameScheduler
  private readonly task: () => void

  constructor(options: { readonly view: FrameScheduler; readonly task: () => void }) {
    this.view = options.view
    this.task = options.task
  }

  readonly request = (): void => {
    if (this.frame !== undefined) return
    this.frame = this.view.requestAnimationFrame(() => {
      this.frame = undefined
      this.task()
    })
  }

  readonly dispose = (): void => {
    if (this.frame === undefined) return
    this.view.cancelAnimationFrame(this.frame)
    this.frame = undefined
  }
}
