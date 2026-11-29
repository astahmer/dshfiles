import { useEffect } from 'react'

const TITLE_PREFIX = /^⟳ \d+ · /u

/**
 * The browser tab says how many threads work while you look elsewhere: "⟳ 2 · <title>". The Host page owns the title,
 * so this only adds or removes its own prefix, re-applying it when the page renames the tab.
 */
export const useWorkingTabTitle = (count: number, enabled: boolean): void => {
  useEffect(() => {
    if (!enabled || typeof document === 'undefined') return
    const apply = (): void => {
      const base = document.title.replace(TITLE_PREFIX, '')
      const next = count > 0 ? `⟳ ${String(count)} · ${base}` : base
      if (document.title !== next) document.title = next
    }
    apply()
    const head = document.head
    const observer = new MutationObserver(apply)
    observer.observe(head, { subtree: true, childList: true, characterData: true })
    return () => {
      observer.disconnect()
      const base = document.title.replace(TITLE_PREFIX, '')
      if (document.title !== base) document.title = base
    }
  }, [count, enabled])
}
