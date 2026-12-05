import { describe, expect, it, vi } from 'vitest'
import { FrameBatch } from './frame-batch.js'

const scheduler = () => {
  const frames = new Map<number, FrameRequestCallback>()
  let next = 0
  return {
    frames,
    view: {
      requestAnimationFrame: (callback: FrameRequestCallback): number => {
        next += 1
        frames.set(next, callback)
        return next
      },
      cancelAnimationFrame: (handle: number): void => {
        frames.delete(handle)
      },
    },
    flush: (): void => {
      const due = [...frames.values()]
      frames.clear()
      for (const callback of due) callback(0)
    },
  }
}

describe('FrameBatch', () => {
  it('runs the task once in the next frame, however often it was requested', () => {
    const frame = scheduler()
    const task = vi.fn()
    const batch = new FrameBatch({ view: frame.view, task })
    batch.request()
    batch.request()
    batch.request()
    expect(task).not.toHaveBeenCalled()
    expect(frame.frames.size).toBe(1)
    frame.flush()
    expect(task).toHaveBeenCalledTimes(1)
    batch.request()
    frame.flush()
    expect(task).toHaveBeenCalledTimes(2)
  })

  it('drops a pending run when disposed', () => {
    const frame = scheduler()
    const task = vi.fn()
    const batch = new FrameBatch({ view: frame.view, task })
    batch.request()
    batch.dispose()
    frame.flush()
    expect(task).not.toHaveBeenCalled()
  })
})
