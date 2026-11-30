import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ShimmerText } from '../src/components/motion/text.js'

interface Started {
  readonly element: Element
  readonly keyframes: readonly Keyframe[]
  readonly cancel: ReturnType<typeof vi.fn>
}

let started: Started[] = []
const native = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate')

beforeEach(() => {
  started = []
  // jsdom has no Web Animations; record what the component hands the browser instead.
  HTMLElement.prototype.animate = function (this: HTMLElement, keyframes: Keyframe[] | PropertyIndexedKeyframes | null) {
    const cancel = vi.fn()
    started.push({ element: this, keyframes: Array.isArray(keyframes) ? keyframes : [], cancel })
    // SAFETY: the component reads only `cancel` and `startTime` of what `animate` returns; the stub has both.
    return { cancel, startTime: null } as Partial<Animation> as Animation
  }
})

afterEach(() => {
  cleanup()
  if (native === undefined) Reflect.deleteProperty(HTMLElement.prototype, 'animate')
  else Object.defineProperty(HTMLElement.prototype, 'animate', native)
  vi.unstubAllGlobals()
})

const animatedProperties = (): string[] => [
  ...new Set(started.flatMap(({ keyframes }) => keyframes.flatMap(frame => Object.keys(frame).filter(key => key !== 'offset' && key !== 'easing')))),
]

describe('ShimmerText', () => {
  it('sweeps with compositor-only transforms, so a running label costs the page no per-frame work', () => {
    render(<ShimmerText>Working</ShimmerText>)
    expect(started.length).toBeGreaterThan(0)
    expect(animatedProperties()).toEqual(['transform'])
  })

  it('reads its label once: the highlighted copy is hidden from assistive technology', () => {
    render(<ShimmerText>Working</ShimmerText>)
    const copies = screen.getAllByText('Working')
    expect(copies.filter(copy => copy.closest('[aria-hidden="true"]') === null)).toHaveLength(1)
  })

  it('stops the sweep when the label unmounts', () => {
    const { unmount } = render(<ShimmerText>Working</ShimmerText>)
    unmount()
    expect(started.every(({ cancel }) => cancel.mock.calls.length === 1)).toBe(true)
  })

  it('shows plain text without animating when inactive', () => {
    render(<ShimmerText active={false}>Done</ShimmerText>)
    expect(started).toHaveLength(0)
    expect(screen.getAllByText('Done')).toHaveLength(1)
  })

  it('shows plain text without animating under reduced motion', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('reduce'),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
    render(<ShimmerText>Working</ShimmerText>)
    expect(started).toHaveLength(0)
    expect(screen.getAllByText('Working')).toHaveLength(1)
  })
})
