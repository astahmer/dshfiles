import { SnugHead } from './picker-atoms.js'

/**
 * What a snug fit reads and writes (round 6 V12, round 7 W4). Releasing and capping a head write the page; reading its
 * room after a write restyles and lays out the whole page. Measuring happens in a ruler in its own shadow root and lays
 * out only the ruler.
 */
export type SnugFitPage<Head, Font extends { readonly key: string }> = {
  readonly release: (head: Head) => void
  readonly read: (head: Head) => { readonly room: number; readonly text: string; readonly font: Font }
  readonly measure: (font: Font, text: string) => number
  readonly cap: (head: Head, width: number | undefined) => void
}

/** One observed box's new width, from a ResizeObserver entry. */
export type SnugResize<Target extends object> = { readonly target: Target; readonly width: number }

/**
 * Fits every visible model row's cut head in one pass (2026-12-01). Each row used to release, read, measure and cap its
 * own head, from its layout effect and again from its own ResizeObserver: every read after a write laid out the page,
 * about 100 ms on a long thread, so opening the picker blocked 6–17 s. Here every head is released first, read once
 * (one page layout), measured in a ruler in a shadow root, then capped.
 */
export class SnugFit {
  static run<Head, Font extends { readonly key: string }>(heads: readonly Head[], page: SnugFitPage<Head, Font>): void {
    for (const head of heads) page.release(head)
    const reads = heads.map(head => ({ head, ...page.read(head) }))
    const widths = reads.map(read => SnugHead.width({ text: read.text, room: read.room, measure: text => page.measure(read.font, text) }))
    reads.forEach((read, index) => page.cap(read.head, widths[index]))
  }

  /**
   * The boxes whose width changed since the last delivery. A first sighting is the observer's initial delivery, which
   * follows the fit the row's mount already ran, so it only records the width.
   */
  static resized<Target extends object>(entries: readonly SnugResize<Target>[], last: WeakMap<Target, number>): readonly Target[] {
    const changed: Target[] = []
    for (const entry of entries) {
      const previous = last.get(entry.target)
      last.set(entry.target, entry.width)
      if (previous !== undefined && previous !== entry.width) changed.push(entry.target)
    }
    return changed
  }
}

type RulerFont = {
  readonly key: string
  readonly font: string
  readonly letterSpacing: string
  readonly fontFeatureSettings: string
  readonly fontVariationSettings: string
}

const pending = new Set<HTMLElement>()
const headsByBox = new Map<Element, Set<HTMLElement>>()
const lastWidths = new WeakMap<Element, number>()
let scheduled = false
let observer: ResizeObserver | undefined
let rulerBox: HTMLDivElement | undefined
let ruler: HTMLSpanElement | undefined
let rulerFont = ''

// Round 7 W4: measured with a hidden span in the head's own computed font (a canvas misread its 450 weight, so the head
// kept a gap). The span sits outside the name, so its text never joins the name's, in the shadow root of a zero-size
// `contain: strict` box. A text change in the page itself re-matched the page's `:has()` rules (156 on a long thread) and
// cost 28–31 ms a measure even inside that box; in the shadow root it costs 0.02 ms (2026-12-01).
const rulerSpan = (): HTMLSpanElement => {
  if (ruler !== undefined && rulerBox?.isConnected === true) return ruler
  rulerBox = document.createElement('div')
  rulerBox.setAttribute('aria-hidden', 'true')
  rulerBox.setAttribute('data-model-picker-ruler', '')
  Object.assign(rulerBox.style, {
    position: 'fixed',
    left: '0',
    top: '0',
    width: '0',
    height: '0',
    overflow: 'hidden',
    visibility: 'hidden',
    contain: 'strict',
    pointerEvents: 'none',
  })
  ruler = document.createElement('span')
  ruler.style.whiteSpace = 'pre'
  rulerBox.attachShadow({ mode: 'open' }).append(ruler)
  rulerFont = ''
  document.body.append(rulerBox)
  return ruler
}

const domPage: SnugFitPage<HTMLElement, RulerFont> = {
  release: head => {
    head.style.maxWidth = ''
  },
  read: head => {
    const style = getComputedStyle(head)
    const font = {
      font: style.font,
      letterSpacing: style.letterSpacing,
      fontFeatureSettings: style.fontFeatureSettings,
      fontVariationSettings: style.fontVariationSettings,
    }
    return { room: head.clientWidth, text: head.textContent ?? '', font: { ...font, key: Object.values(font).join('|') } }
  },
  measure: (font, text) => {
    const span = rulerSpan()
    if (font.key !== rulerFont) {
      Object.assign(span.style, {
        font: font.font,
        letterSpacing: font.letterSpacing,
        fontFeatureSettings: font.fontFeatureSettings,
        fontVariationSettings: font.fontVariationSettings,
      })
      rulerFont = font.key
    }
    span.textContent = text
    return span.getBoundingClientRect().width
  },
  cap: (head, width) => {
    if (width !== undefined) head.style.maxWidth = `${String(width)}px`
  },
}

const flush = (): void => {
  scheduled = false
  const heads = [...pending].filter(head => head.isConnected)
  pending.clear()
  if (heads.length > 0) SnugFit.run(heads, domPage)
}

// Every row's mount in one React commit lands here before the browser draws, so they share one microtask flush.
const schedule = (head: HTMLElement): void => {
  pending.add(head)
  if (scheduled) return
  scheduled = true
  queueMicrotask(flush)
}

// One observer for every row, so a resize refits all the heads it moved in one pass.
const sharedObserver = (): ResizeObserver => {
  observer ??= new ResizeObserver(entries => {
    const changed = SnugFit.resized(
      entries.map(entry => ({ target: entry.target, width: entry.contentRect.width })),
      lastWidths,
    )
    for (const box of changed) for (const head of headsByBox.get(box) ?? []) pending.add(head)
    flush()
  })
  return observer
}

/**
 * Keeps a cut head snug: fitted now, with every other row mounting in the same commit, and again when one of `boxes`
 * (its row, which select mode narrows, and the name around it) changes width. Returns the cleanup.
 */
export const watchSnugHead = (head: HTMLElement, boxes: readonly Element[]): (() => void) => {
  if (typeof ResizeObserver === 'undefined') return () => undefined
  const watcher = sharedObserver()
  for (const box of boxes) {
    const heads = headsByBox.get(box) ?? new Set<HTMLElement>()
    if (heads.size === 0) watcher.observe(box)
    heads.add(head)
    headsByBox.set(box, heads)
  }
  schedule(head)
  return () => {
    pending.delete(head)
    for (const box of boxes) {
      const heads = headsByBox.get(box)
      heads?.delete(head)
      if (heads?.size !== 0) continue
      headsByBox.delete(box)
      watcher.unobserve(box)
    }
    if (headsByBox.size > 0) return
    rulerBox?.remove()
    rulerBox = undefined
    ruler = undefined
  }
}
