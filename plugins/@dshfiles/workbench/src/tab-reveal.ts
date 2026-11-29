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
/**
 * The empty space after the last tab (dockview-theme.css draws it as the strip's `::after`), so the strip can scroll
 * its start edge past a cut tab when the selected tab is the last one. A pseudo-element flex item counts as scrollable
 * overflow in every engine, and Dockview's own scrollbar clamps to that same scroll width.
 */
export const STRIP_END_SPACE_PROPERTY = '--dshfiles-workbench-strip-end-space'

const settled = new WeakMap<Element, ReturnType<typeof setTimeout>>()
/** The end space each strip currently carries, so its natural scroll width can be measured without it. */
const endSpaces = new WeakMap<Element, number>()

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
  /** The scroll width of the tabs alone, without any end space this module added. */
  readonly scrollWidth: number
}

/** Where the strip scrolls, and how much empty space it needs after its last tab to get there. */
export interface StripReveal {
  readonly scrollLeft: number
  readonly endSpace: number
}

/**
 * Where the strip should scroll so the selected tab is whole and the strip's start edge does not cut a tab mid-word.
 * The selected tab comes first; the start edge then snaps back to show the cut tab whole when the selected tab still
 * fits, or forward past it otherwise. Snapping forward can need more scroll than the tabs give: with the last tab
 * selected the strip already sits at its end, and a clamped snap left a sliver of the cut tab (its close button) at the
 * start. That case asks for the missing pixels as end space after the last tab, never more than the cut tab's sliver.
 */
export const revealTarget = (view: StripView, tabs: readonly TabSpan[], active: number): StripReveal => {
  const selected = tabs[active]
  const furthest = Math.max(view.scrollWidth - view.clientWidth, 0)
  const clamp = (offset: number): number => Math.min(Math.max(offset, 0), furthest)
  const at = (scrollLeft: number, endSpace = 0): StripReveal => ({ scrollLeft, endSpace })
  if (selected === undefined) return at(clamp(view.scrollLeft))
  let target = view.scrollLeft
  if (selected.start < target - REVEAL_TOLERANCE_PX) target = selected.start
  else if (selected.end > target + view.clientWidth + REVEAL_TOLERANCE_PX) target = selected.end - view.clientWidth
  target = clamp(target)
  const cut = tabs.find(
    (tab, index) => index !== active && tab.start < target - REVEAL_TOLERANCE_PX && tab.end > target + REVEAL_TOLERANCE_PX,
  )
  if (cut === undefined) return at(target)
  // Show the cut tab whole when the selected one still fits after it; otherwise start at the tab after it.
  if (selected.end <= cut.start + view.clientWidth + REVEAL_TOLERANCE_PX) return at(clamp(cut.start))
  if (selected.start < cut.end - REVEAL_TOLERANCE_PX) return at(target)
  const forward = Math.max(cut.end, 0)
  return at(forward, forward > furthest + REVEAL_TOLERANCE_PX ? forward - furthest : 0)
}

const scrollIntoStrip = (strip: HTMLElement, tab: HTMLElement): void => {
  const origin = strip.getBoundingClientRect().left - strip.scrollLeft
  const tabs = Array.from(strip.querySelectorAll<HTMLElement>(TAB_SELECTOR))
  const spans = tabs.map(each => {
    const box = each.getBoundingClientRect()
    return { start: box.left - origin, end: box.right - origin }
  })
  const current = endSpaces.get(strip) ?? 0
  const view = { scrollLeft: strip.scrollLeft, clientWidth: strip.clientWidth, scrollWidth: strip.scrollWidth - current }
  const target = revealTarget(view, spans, tabs.indexOf(tab))
  if (Math.abs(target.endSpace - current) >= REVEAL_TOLERANCE_PX || (target.endSpace === 0 && current !== 0)) {
    if (target.endSpace === 0) {
      strip.style.removeProperty(STRIP_END_SPACE_PROPERTY)
      endSpaces.delete(strip)
    } else {
      strip.style.setProperty(STRIP_END_SPACE_PROPERTY, `${Math.ceil(target.endSpace)}px`)
      endSpaces.set(strip, Math.ceil(target.endSpace))
    }
  }
  if (Math.abs(target.scrollLeft - strip.scrollLeft) < REVEAL_TOLERANCE_PX) return
  strip.scrollLeft = target.scrollLeft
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
        if (strip === null) continue
        TabReveal.cancel(strip)
        if (strip instanceof HTMLElement) strip.style.removeProperty(STRIP_END_SPACE_PROPERTY)
        endSpaces.delete(strip)
      }
    }
  }
}
