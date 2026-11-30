// @vitest-environment jsdom
import { Profiler } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ComposerAnnotation } from '@dshfiles/dshx/client'
import { AnnotationMarks } from '../src/native/chat/annotation-marks.tsx'

const NO_ANNOTATIONS: readonly ComposerAnnotation[] = []
const ONE_ANNOTATION: readonly ComposerAnnotation[] = [
  {
    id: 'draft:1',
    text: 'Alpha beta',
    comment: '',
    source: 'step=step-1&block=0',
    sent: false,
  },
]

// One stable snapshot per test: useSyncExternalStore compares identity on every read.
let current: readonly ComposerAnnotation[] = NO_ANNOTATIONS

vi.mock('@dshfiles/dshx/client', () => ({
  Composer: {},
  useContract: () => ({
    status: 'active',
    value: {
      annotations: () => ({ subscribe: () => () => undefined, get: () => current }),
      removeAnnotation: () => undefined,
      setAnnotationComment: () => undefined,
    },
  }),
}))

beforeAll(() => {
  window.requestAnimationFrame = callback => window.setTimeout(() => callback(0), 0)
  window.cancelAnimationFrame = id => window.clearTimeout(id)
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  Range.prototype.getBoundingClientRect ??= () => DOMRect.fromRect({ x: 100, y: 200, width: 200, height: 20 })
  Range.prototype.getClientRects ??= () => {
    const rect = DOMRect.fromRect({ x: 100, y: 200, width: 200, height: 20 })
    return Object.assign([rect], { item: (index: number) => (index === 0 ? rect : null) })
  }
})

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  current = NO_ANNOTATIONS
})

const t = (key: string): string => key

/** A mounted thread: the main slot, its transcript column and a status line animating inside it. */
const mountedThread = (): { readonly container: HTMLElement; readonly animated: HTMLElement } => {
  const main = document.createElement('div')
  main.setAttribute('data-slot', 'main')
  const container = document.createElement('div')
  container.innerHTML = '<div data-chat-flow-kind="assistant-step" data-chat-flow-key="step-1"><p>Alpha beta gamma.</p></div>'
  const animated = document.createElement('span')
  main.append(container, animated)
  document.body.append(main)
  return { container, animated }
}

/** Write the animated element's style the way a per-frame animation does, letting each scheduled frame run. */
const animateFrames = async (element: HTMLElement, frames: number): Promise<void> => {
  for (let frame = 0; frame < frames; frame += 1) {
    await act(async () => {
      element.style.backgroundPositionX = `${frame}%`
      await new Promise(resolve => {
        setTimeout(resolve, 0)
      })
      await new Promise(resolve => {
        setTimeout(resolve, 0)
      })
    })
  }
}

describe('AnnotationMarks while the draft is idle', () => {
  it('measures nothing while the draft holds no annotation, however the page animates', async () => {
    const { container, animated } = mountedThread()
    const measure = vi.spyOn(container, 'getBoundingClientRect')
    render(<AnnotationMarks sessionId="s1" containerRef={{ current: container }} mode="column" t={t as never} />)
    await animateFrames(animated, 10)
    expect(measure).not.toHaveBeenCalled()
  })

  it('does not re-render when an animation elsewhere leaves the annotation layout unchanged', async () => {
    current = ONE_ANNOTATION
    const { container, animated } = mountedThread()
    let commits = 0
    render(
      <Profiler
        id="marks"
        onRender={() => {
          commits += 1
        }}
      >
        <AnnotationMarks sessionId="s1" containerRef={{ current: container }} mode="column" t={t as never} />
      </Profiler>,
    )
    await animateFrames(animated, 2)
    // oxlint-disable-next-line antislop/no-passthrough-variable -- a snapshot of the count before the next frames.
    const settled = commits
    await animateFrames(animated, 10)
    expect(commits).toBe(settled)
  })
})
