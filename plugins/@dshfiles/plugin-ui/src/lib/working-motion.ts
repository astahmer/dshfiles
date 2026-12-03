import * as React from 'react'

/**
 * Whether the page's working indicators move (DESIGN.md Working). The StatusGlyph spinner and the working shimmer keep
 * the compositor drawing every display frame while any thread works: ~15% of a core in a software-rendered browser
 * for one sidebar of working rows, ~0% held still (docs/performance.md, "Working indicators, held still").
 *
 * dshx inlines the kit into each bundle, so the state lives on the page like `host-connection`: `apply(false)` writes
 * `html[data-still-indicators]`, and the shared sheet stops the marks under it. thread-sidebar owns the setting.
 */
export const STILL_INDICATORS_ATTRIBUTE = 'data-still-indicators'

const root = (): HTMLElement | undefined => (typeof document === 'undefined' ? undefined : document.documentElement)

export const WorkingMotion = {
  /** `animate` false holds every spinner and shimmer still; true (the default) lets them move. */
  apply(animate: boolean): void {
    const element = root()
    if (element === undefined) return
    if (animate) element.removeAttribute(STILL_INDICATORS_ATTRIBUTE)
    else element.setAttribute(STILL_INDICATORS_ATTRIBUTE, '')
  },
  animates: (): boolean => root()?.hasAttribute(STILL_INDICATORS_ATTRIBUTE) !== true,
}

/** Applies the owner's setting while it is mounted; unmounting gives the page its motion back. */
export const useWorkingMotion = (animate: boolean): void => {
  React.useEffect(() => {
    WorkingMotion.apply(animate)
    return () => WorkingMotion.apply(true)
  }, [animate])
}
