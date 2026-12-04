import { useEffect, useState, useSyncExternalStore, type JSX } from 'react'
import { SeasonalModel } from './activation.js'
import type { SeasonalState, Source } from './controller.js'

const systemClock = (): Date => new Date()

/**
 * "12 days to Christmas" in the status strip while the theme is active and the countdown is on, from November 24 to
 * December 25. While it shows, its only timer is one timeout to the next local midnight, re-armed once a day, plus one
 * `visibilitychange` listener so a tab back from a sleep across midnight reads the new day. Hidden, it arms nothing.
 */
export function CountdownStatusItem(props: { readonly controller: Source<SeasonalState>; readonly now?: () => Date }): JSX.Element | null {
  const { controller } = props
  const now = props.now ?? systemClock
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  const [day, setDay] = useState(0)
  const text = state.active && state.settings.countdown ? SeasonalModel.countdownText(SeasonalModel.daysUntilChristmas(now())) : null
  const visible = text !== null
  useEffect(() => {
    if (!visible) return undefined
    const nextDay = (): void => setDay(value => value + 1)
    const timer = setTimeout(nextDay, SeasonalModel.msUntilNextMidnight(now()))
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible') nextDay()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [visible, day, now])
  if (text === null) return null
  return (
    <span className="dshx-root dshx:flex dshx:min-w-0 dshx:items-center dshx:gap-1" data-testid="status-item-seasonal-countdown">
      <span aria-hidden="true">🎄</span>
      <span className="dshx:min-w-0 dshx:truncate">{text}</span>
    </span>
  )
}
