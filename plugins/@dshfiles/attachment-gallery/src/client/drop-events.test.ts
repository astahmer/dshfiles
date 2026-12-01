// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installDocumentDropEvents } from './drop-events.js'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  document.body.replaceChildren()
})

/** One mounted composer: an anchor inside `parent`, and what its listeners did. */
const mountView = (parent: Element | null, canAcceptDrop = true) => {
  const anchor = document.createElement('span')
  parent?.append(anchor)
  const added: File[][] = []
  const active: boolean[] = []
  cleanups.push(
    installDocumentDropEvents(
      canAcceptDrop,
      files => {
        added.push([...files])
      },
      { current: 0 },
      value => {
        active.push(value)
      },
      () => anchor,
    ),
  )
  return { anchor, added, active }
}

const fileEvent = (type: string, target: Element): Event => {
  const file = new File(['x'], 'report.pdf', { type: 'application/pdf' })
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files: [file], items: [], dropEffect: 'none' } })
  target.dispatchEvent(event)
  return event
}

const thread = (): HTMLElement => document.body.appendChild(document.createElement('section'))

describe('document file drops', () => {
  it('adds a dropped file to the composer on screen, not to a thread kept mounted off screen', () => {
    const onScreen = mountView(thread())
    // Workbench keeps a released thread mounted in a container outside the document.
    const kept = mountView(document.createElement('section'))
    const event = fileEvent('drop', onScreen.anchor.parentElement ?? document.body)
    expect(onScreen.added).toHaveLength(1)
    expect(onScreen.added[0]?.[0]?.name).toBe('report.pdf')
    expect(kept.added).toEqual([])
    expect(event.defaultPrevented).toBe(true)
  })

  it('leaves a hidden or inert composer out, and shows it no drop overlay', () => {
    const onScreen = mountView(thread())
    const hiddenThread = thread()
    hiddenThread.hidden = true
    const hidden = mountView(hiddenThread)
    const inertThread = thread()
    inertThread.setAttribute('inert', '')
    const inert = mountView(inertThread)
    fileEvent('dragenter', document.body)
    expect(onScreen.active).toEqual([true])
    expect(hidden.active).toEqual([])
    expect(inert.active).toEqual([])
    fileEvent('drop', document.body)
    expect(onScreen.added).toHaveLength(1)
    expect(hidden.added).toEqual([])
    expect(inert.added).toEqual([])
  })

  it('gives a drop to the thread it lands on when two threads are on screen', () => {
    const main = mountView(thread())
    const side = mountView(thread())
    const landed = side.anchor.parentElement?.appendChild(document.createElement('p')) ?? document.body
    fileEvent('drop', landed)
    expect(side.added).toHaveLength(1)
    expect(main.added).toEqual([])
    // Dropped outside both (the sidebar): one composer takes it, the earliest mounted.
    fileEvent('drop', document.body)
    expect(main.added).toHaveLength(1)
    expect(side.added).toHaveLength(1)
  })

  it('does not hand a refused drop to another thread', () => {
    const locked = mountView(thread(), false)
    const other = mountView(thread())
    fileEvent('drop', locked.anchor.parentElement ?? document.body)
    expect(locked.added).toEqual([])
    expect(other.added).toEqual([])
  })

  it('stops addressing a view once it unmounts', () => {
    const first = mountView(thread())
    const second = mountView(thread())
    cleanups.shift()?.()
    const spy = vi.fn()
    document.addEventListener('drop', spy)
    fileEvent('drop', document.body)
    document.removeEventListener('drop', spy)
    expect(first.added).toEqual([])
    expect(second.added).toHaveLength(1)
    expect(spy).toHaveBeenCalledTimes(1)
  })
})
