import type { DockviewApi, DockviewGroupPanel } from 'dockview-react'

const TABLIST_SELECTOR = '.dv-tabs-container'
const ACTIVE_TAB_SELECTOR = '.dv-tabs-container > .dv-tab.dv-active-tab'
const TAB_SELECTOR = ':scope > .dv-tab'
/** Sub-pixel layout noise is not worth a scroll: Dockview reports fractional tab edges. */
const REVEAL_TOLERANCE_PX = 1
/**
 * A tab mounts in pieces (title, project chip, close button, status dot), and Dockview scrolls the strip at activation
 * before those widths exist. Revealing on every one of those resizes moved the strip back and forth several times per
 * open, which reads as the strip vibrating. Wait for the strip to stop resizing, then correct once.
 */
const REVEAL_SETTLE_MS = 100

const settled = new WeakMap<Element, ReturnType<typeof setTimeout>>()

/** How far `strip` must scroll to hold `tab` whole; 0 when the tab is already inside. */
export const revealOffset = (strip: Pick<DOMRect, 'left' | 'right'>, tab: Pick<DOMRect, 'left' | 'right'>): number => {
  const deficit = tab.left < strip.left ? tab.left - strip.left : tab.right > strip.right ? tab.right - strip.right : 0
  return Math.abs(deficit) < REVEAL_TOLERANCE_PX ? 0 : deficit
}

/** A tab's extent in the strip's scrolled content, in pixels from the content's start. */
export interface TabSpan {
  readonly start: number
  readonly end: number
}

export interface StripView {
  readonly scrollLeft: number
  readonly clientWidth: number
  readonly scrollWidth: number
}

/**
 * Where the strip should scroll so the selected tab is whole and the strip's start edge does not cut a tab mid-word.
 * The selected tab comes first; the start edge then snaps back to show the cut tab whole when the selected tab still
 * fits, or forward past it otherwise. Never past what the strip can scroll: a clamped write is measured as the same clip
 * on the next reveal and the strip keeps nudging instead of settling.
 */
export const revealTarget = (view: StripView, tabs: readonly TabSpan[], active: number): number => {
  const selected = tabs[active]
  const furthest = Math.max(view.scrollWidth - view.clientWidth, 0)
  const clamp = (offset: number): number => Math.min(Math.max(offset, 0), furthest)
  if (selected === undefined) return clamp(view.scrollLeft)
  let target = view.scrollLeft
  if (selected.start < target - REVEAL_TOLERANCE_PX) target = selected.start
  else if (selected.end > target + view.clientWidth + REVEAL_TOLERANCE_PX) target = selected.end - view.clientWidth
  target = clamp(target)
  const cut = tabs.find(
    (tab, index) => index !== active && tab.start < target - REVEAL_TOLERANCE_PX && tab.end > target + REVEAL_TOLERANCE_PX,
  )
  if (cut === undefined) return target
  // Show the cut tab whole when the selected one still fits after it; otherwise start at the tab after it.
  if (selected.end <= cut.start + view.clientWidth + REVEAL_TOLERANCE_PX) return clamp(cut.start)
  const forward = clamp(cut.end)
  return selected.start >= forward - REVEAL_TOLERANCE_PX ? forward : target
}

const scrollIntoStrip = (strip: HTMLElement, tab: HTMLElement): void => {
  const origin = strip.getBoundingClientRect().left - strip.scrollLeft
  const tabs = Array.from(strip.querySelectorAll<HTMLElement>(TAB_SELECTOR))
  const spans = tabs.map(each => {
    const box = each.getBoundingClientRect()
    return { start: box.left - origin, end: box.right - origin }
  })
  const target = revealTarget(strip, spans, tabs.indexOf(tab))
  if (Math.abs(target - strip.scrollLeft) < REVEAL_TOLERANCE_PX) return
  strip.scrollLeft = target
}

/** Dockview scrolls at activation, before React has mounted the title and header actions that set the final widths. */
export class TabReveal {
  /**
   * Scroll only the strip, and only once its layout settles: `scrollIntoView` also scrolls every scrollable ancestor
   * (the group, the workbench root, the frame's clipped centre column), and revealing on each mounted part's resize
   * made the strip oscillate.
   */
  static reveal(group: DockviewGroupPanel): void {
    const tab = group.element.querySelector<HTMLElement>(ACTIVE_TAB_SELECTOR)
    const strip = tab?.parentElement ?? null
    if (tab === null || strip === null) return
    const pending = settled.get(strip)
    if (pending !== undefined) clearTimeout(pending)
    settled.set(
      strip,
      setTimeout(() => {
        settled.delete(strip)
        if (!tab.isConnected) return
        scrollIntoStrip(strip, tab)
      }, REVEAL_SETTLE_MS),
    )
  }

  /** Drop pending work for a strip that is going away. */
  static cancel(strip: Element): void {
    const pending = settled.get(strip)
    if (pending === undefined) return
    clearTimeout(pending)
    settled.delete(strip)
  }

  /**
   * Reveal the selected tab whenever it changes: a tab is selected, opened, moved, or the New tab chooser turns into a
   * view; and when the selected tab itself changes width (its title or project chip loads). Also on a window resize
   * and a restored layout. Every trigger goes through the settle delay in `reveal`, so a tab mounting in pieces
   * (title, project chip, close button, status dot) is corrected once, after the last piece, never once per piece:
   * correcting each one moved the strip back and forth, which read as the strip vibrating.
   */
  static retain(api: DockviewApi): () => void {
    const revealAll = (): void => {
      for (const group of api.groups) TabReveal.reveal(group)
    }
    // The selected tab of each group, watched for a width change after it is selected.
    const resized = new ResizeObserver(entries => {
      for (const entry of entries) {
        const group = api.groups.find(candidate => candidate.element.contains(entry.target))
        if (group !== undefined) TabReveal.reveal(group)
      }
    })
    const watchSelected = (): void => {
      resized.disconnect()
      for (const group of api.groups) {
        const tab = group.element.querySelector(ACTIVE_TAB_SELECTOR)
        if (tab !== null) resized.observe(tab)
      }
    }
    const selectionChanged = (): void => {
      watchSelected()
      revealAll()
    }
    window.addEventListener('resize', revealAll)
    const subscriptions = [
      api.onDidLayoutFromJSON(selectionChanged),
      api.onDidActivePanelChange(selectionChanged),
      api.onDidAddPanel(selectionChanged),
      // A closed chooser or tab shifts the ones after it: the start edge can land mid-tab.
      api.onDidRemovePanel(selectionChanged),
      api.onDidMovePanel(selectionChanged),
      api.onDidActiveGroupChange(selectionChanged),
    ]
    watchSelected()
    return () => {
      window.removeEventListener('resize', revealAll)
      for (const subscription of subscriptions) subscription.dispose()
      resized.disconnect()
      for (const group of api.groups) {
        const strip = group.element.querySelector(TABLIST_SELECTOR)
        if (strip !== null) TabReveal.cancel(strip)
      }
    }
  }
}
