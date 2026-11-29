import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@dshfiles/plugin-ui/components/ui/tooltip'
import { AlarmClockIcon, CircleCheckIcon, PinIcon, PinOffIcon, PlayIcon, XIcon } from '@dshfiles/plugin-ui/icons'
import type { ThreadSidebarTranslate } from './thread-view-manager.js'

interface ThreadSelectionBarProps {
  readonly count: number
  readonly allPinned: boolean
  readonly allSettled: boolean
  readonly allSnoozed: boolean
  readonly onTogglePinned: () => void
  readonly onSettle: () => void
  readonly onToggleSnoozed: () => void
  readonly onClear: () => void
  readonly t: ThreadSidebarTranslate
}

/**
 * The batch verbs for the selected rows, under the thread list: the row menu's lifecycle verbs, Pin, Done and Snooze,
 * by name (round ten: at the default 200px column the bar was three unlabelled icons, one of them Archive, which the row
 * menu keeps under More). The count and Clear selection share the first line; the verbs, labelled, the second. Its
 * tooltip says how to extend the selection; the sidebar's TooltipProvider times it.
 */
export const ThreadSelectionBar = (props: ThreadSelectionBarProps): JSX.Element => (
  <Tooltip>
    <TooltipTrigger asChild>
      <div
        role="toolbar"
        aria-label={props.t('threadSidebarSelection')}
        data-testid="thread-selection-bar"
        className="dshx:mx-2 dshx:mb-2 dshx:flex dshx:min-w-0 dshx:flex-col dshx:gap-1 dshx:rounded-md dshx:border dshx:bg-card dshx:p-1.5 dshx:text-xs"
      >
        <div className="dshx:flex dshx:min-w-0 dshx:items-center dshx:gap-1">
          <span className="dshx:min-w-0 dshx:flex-1 dshx:truncate dshx:pl-1 dshx:font-medium" aria-live="polite">
            {props.t('threadSidebarSelectedCount', { count: props.count })}
          </span>
          <Button size="icon-xs" variant="ghost" aria-label={props.t('threadSidebarClearSelection')} onClick={props.onClear}>
            <XIcon className="dshx:size-3.5" />
          </Button>
        </div>
        <div className="dshx:flex dshx:min-w-0 dshx:flex-wrap dshx:gap-1" data-selection-verbs="">
          <Button size="xs" variant="outline" className="dshx:min-w-0 dshx:flex-1 dshx:shrink" onClick={props.onTogglePinned}>
            {props.allPinned ? <PinOffIcon strokeWidth={1.5} size={13} /> : <PinIcon strokeWidth={1.5} size={13} />}
            <span className="dshx:truncate">{props.t(props.allPinned ? 'threadSidebarUnpin' : 'threadSidebarPin')}</span>
          </Button>
          <Button size="xs" variant="outline" className="dshx:min-w-0 dshx:flex-1 dshx:shrink" disabled={props.allSettled} onClick={props.onSettle}>
            <CircleCheckIcon strokeWidth={1.5} size={13} />
            <span className="dshx:truncate">{props.t('threadSidebarSettle')}</span>
          </Button>
          <Button size="xs" variant="outline" className="dshx:min-w-0 dshx:flex-1 dshx:shrink" onClick={props.onToggleSnoozed}>
            {props.allSnoozed ? <PlayIcon strokeWidth={1.5} size={13} /> : <AlarmClockIcon strokeWidth={1.5} size={13} />}
            <span className="dshx:truncate">{props.t(props.allSnoozed ? 'threadSidebarUnpark' : 'threadSidebarPark')}</span>
          </Button>
        </div>
      </div>
    </TooltipTrigger>
    <TooltipContent side="top">{props.t('threadSidebarSelectionHint')}</TooltipContent>
  </Tooltip>
)
