import { useEffect, useLayoutEffect, useRef } from 'react'

/**
 * Mounts the next newer rows once the reader moves down to the end of the mounted window. It mounts nothing on its own
 * when the window opens, so a short window cannot page the whole transcript in, and it re-observes after every step: a
 * step that still leaves it in view takes the next one.
 */
export function NewerRowsSentinel({ listRef, hiddenNewer, onVisible }: {
  listRef: { readonly current: HTMLDivElement | null }
  /** Rows the bounded window keeps below the mounted ones. */
  hiddenNewer: number
  /** Mount the next newer rows. */
  onVisible: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  // Streamed rows hand a new callback on every commit; reading the latest one keeps the observer and the reader's
  // scroll direction across them.
  const visible = useRef(onVisible)
  useLayoutEffect(() => { visible.current = onVisible }, [onVisible])
  useEffect(() => {
    if (hiddenNewer <= 0) return
    const target = ref.current
    // The phone layout scrolls a shared conversation scrollport instead of the list.
    const list = listRef.current?.closest<HTMLElement>('[data-conversation-scroll]') ?? listRef.current
    if (target === null || list === null || typeof IntersectionObserver !== 'function') return
    let near = false
    let fired = false
    // A reader already moving toward the newer rows: a window smaller than the view is never paged before they ask.
    let asked = false
    let lastTop: number | null = null
    const take = (): void => {
      if (fired || !near || !asked) return
      fired = true
      visible.current()
    }
    const observer = new IntersectionObserver((records) => {
      near = records.some(record => record.isIntersecting)
      take()
    }, { root: list, rootMargin: '0px 0px 1200px 0px' })
    const onScroll = (): void => {
      const top = list.scrollTop
      if (lastTop !== null && top > lastTop) asked = true
      lastTop = top
      take()
    }
    const onWheel = (event: WheelEvent): void => {
      if (event.deltaY <= 0) return
      asked = true
      take()
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'PageDown' && event.key !== 'ArrowDown') return
      asked = true
      take()
    }
    // A phone has no wheel: a finger dragging the rows up is the same request for newer rows.
    let touchY: number | undefined
    const onTouchStart = (event: TouchEvent): void => {
      touchY = event.touches[0]?.clientY
    }
    const onTouchMove = (event: TouchEvent): void => {
      const y = event.touches[0]?.clientY
      if (touchY === undefined || y === undefined || y >= touchY) return
      asked = true
      take()
    }
    observer.observe(target)
    list.addEventListener('scroll', onScroll, { passive: true })
    list.addEventListener('wheel', onWheel, { passive: true })
    list.addEventListener('keydown', onKey)
    list.addEventListener('touchstart', onTouchStart, { passive: true })
    list.addEventListener('touchmove', onTouchMove, { passive: true })
    return () => {
      observer.disconnect()
      list.removeEventListener('scroll', onScroll)
      list.removeEventListener('wheel', onWheel)
      list.removeEventListener('keydown', onKey)
      list.removeEventListener('touchstart', onTouchStart)
      list.removeEventListener('touchmove', onTouchMove)
    }
  }, [listRef, hiddenNewer])
  return <div ref={ref} aria-hidden="true" data-chat-newer-rows="" />
}
