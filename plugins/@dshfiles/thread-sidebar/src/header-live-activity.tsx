import { StatusGlyph } from '@dshfiles/plugin-ui/components/work-status'
import { cn } from '@dshfiles/plugin-ui/lib/utils'
import { useEffect } from 'react'
import { LiveElapsed } from '@dshfiles/plugin-ui/components/live-elapsed'
import { LiveActivityLine, type LiveTurnView } from './live-activity.js'

/**
 * A subagent's working signal on its title line (SubagentHeaderLineage): the synced spinner and the same live activity
 * line its row shows ("Running pnpm test · 1m 12s"). The parent thread's header no longer draws one (upstream #337: the
 * thread row and the working tab already say so). It sheds parts by the row's width: the elapsed time first, then the
 * step, leaving the glyph.
 *
 * A turn that waits for the user is not Working (unslop H8): it shows the Needs-you glyph and label, and the glyph is
 * what stays in a narrow pane, so a blocked thread never reads as a busy one. That holds for a question (the turn's
 * open call says so) and for an approval or any other pending interaction (the thread's own status says so).
 */
export const HeaderLiveSignal = (props: {
  readonly turn: LiveTurnView | undefined
  /** The thread holds a pending interaction (an approval, a plan review, a question): nothing runs until the user acts. */
  readonly waitingOnYou?: boolean
  readonly labels: { readonly working: string; readonly needsYou: string }
}): JSX.Element => {
  const needsYou = props.turn?.needsYou === true || props.waitingOnYou === true
  return (
    <span
      className={cn(
        'dshx-root dshx:inline-flex dshx:max-w-64 dshx:shrink-0 dshx:items-center dshx:gap-1.5 dshx:px-1 dshx:text-xs dshx:text-muted-foreground dshx:@max-pane-compact:max-w-40',
        'dshx:@max-[36rem]:[&_[data-live-elapsed]]:hidden dshx:@max-[36rem]:[&_[data-live-elapsed-separator]]:hidden dshx:@max-[32rem]:[&_[data-live-step]]:hidden',
      )}
      data-testid="thread-header-live-activity"
      data-needs-you={needsYou ? '' : undefined}
    >
      {/* A screen reader hears the status word when it changes, once: never the step or the clock beside it (D14). */}
      <span className="dshx:sr-only" aria-live="polite" data-header-status-announcer="">
        {needsYou ? props.labels.needsYou : props.labels.working}
      </span>
      <StatusGlyph label={needsYou ? props.labels.needsYou : props.labels.working} status={needsYou ? 'needs-you' : 'working'} />
      {needsYou ? (
        // No shimmer: nothing progresses until the user answers. The clock says how long it has waited.
        <span className="dshx:flex dshx:min-w-0 dshx:items-center dshx:gap-1 dshx:text-foreground">
          <span className="dshx:min-w-0 dshx:truncate" data-live-step="">
            {props.labels.needsYou}
          </span>
          {props.turn?.startedAt === undefined ? null : (
            <>
              <span aria-hidden="true" data-live-elapsed-separator="">
                ·
              </span>
              <LiveElapsed active className="dshx:shrink-0 dshx:text-muted-foreground" since={props.turn.startedAt} />
            </>
          )}
        </span>
      ) : (
        <LiveActivityLine active startedAt={props.turn?.startedAt} step={props.turn?.step ?? props.labels.working} />
      )}
    </span>
  )
}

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
