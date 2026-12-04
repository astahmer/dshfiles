export type VisibleTurns = { readonly first: number; readonly last: number }

export const observeVisibleTurns = ({
  column,
  scroller,
  onChange,
}: {
  readonly column: HTMLElement
  readonly scroller: HTMLElement
  readonly onChange: (range: VisibleTurns | null) => void
}): (() => void) => {
  if (typeof IntersectionObserver !== 'function' || typeof ResizeObserver !== 'function') return () => {}
  const visible = new Set<Element>()
  const sized = new Set<Element>()
  let previous: VisibleTurns | null | undefined

  const publish = () => {
    let first = Infinity
    let last = -Infinity
    for (const row of visible) {
      const turn = Number(row.getAttribute('data-chat-turn'))
      if (!Number.isFinite(turn)) continue
      first = Math.min(first, turn)
      last = Math.max(last, turn)
    }
    const next = Number.isFinite(first) ? { first, last } : null
    if (previous !== undefined && next?.first === previous?.first && next?.last === previous?.last) return
    previous = next
    onChange(next)
  }

  const isRow = (element: Element) => element.parentElement === column && element.hasAttribute('data-chat-turn')
  // A positive threshold distinguishes touching the viewport edge from overlapping it.
  const intersections = new IntersectionObserver(
    entries => {
      for (const entry of entries) {
        if (sized.has(entry.target) && isRow(entry.target) && entry.intersectionRect.height > 0) visible.add(entry.target)
        else visible.delete(entry.target)
      }
      publish()
    },
    { root: scroller, threshold: 1e-12 },
  )

  // A zero-area row can have intersectionRatio 1 both before and after it expands.
  const sizes = new ResizeObserver(entries => {
    for (const entry of entries) {
      if (!isRow(entry.target)) continue
      if ((entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height) > 0) {
        if (!sized.has(entry.target)) intersections.observe(entry.target)
        sized.add(entry.target)
      } else {
        intersections.unobserve(entry.target)
        sized.delete(entry.target)
        visible.delete(entry.target)
      }
    }
    publish()
  })

  const syncRow = (element: Element) => {
    if (isRow(element)) sizes.observe(element, { box: 'border-box' })
    else {
      sizes.unobserve(element)
      intersections.unobserve(element)
      sized.delete(element)
      visible.delete(element)
    }
  }
  const children = new MutationObserver(records => {
    for (const record of records) {
      for (const node of record.removedNodes) if (node instanceof Element) syncRow(node)
      for (const node of record.addedNodes) if (node instanceof Element) syncRow(node)
    }
    publish()
  })
  children.observe(column, { childList: true })
  const labels = new MutationObserver(records => {
    for (const { target } of records) if (target instanceof Element && target.parentElement === column) syncRow(target)
    publish()
  })
  labels.observe(column, { subtree: true, attributes: true, attributeFilter: ['data-chat-turn'] })
  for (const row of column.children) syncRow(row)
  publish()
  return () => {
    children.disconnect()
    labels.disconnect()
    sizes.disconnect()
    intersections.disconnect()
  }
}
