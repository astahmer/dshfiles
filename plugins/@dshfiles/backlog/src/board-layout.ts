import type { BacklogStatus } from './item.js'
import { boardStatuses } from './panel-preferences.js'

/**
 * The board's narrow-pane layout and its column menu, as class lists a test can read.
 *
 * Below 42rem five columns no longer fit side by side (at 390 px each was ~57 px: "Dro", "In progress" under its glyph,
 * no + button). There the row scrolls sideways and snaps to whole columns, each column 18rem wide (88% of a phone pane,
 * so the next column's edge shows: the scroll hint). Wider panes keep every column in view.
 */
export const BOARD_LAYOUT = {
  columns:
    'dshx:@max-pane-compact:snap-x dshx:@max-pane-compact:snap-mandatory dshx:@max-pane-compact:overflow-x-auto dshx:@max-pane-compact:overscroll-x-contain dshx:@max-pane-compact:pb-1',
  column:
    'dshx:@max-pane-compact:w-72 dshx:@max-pane-compact:flex-none dshx:@max-pane-compact:snap-start dshx:@max-pane-narrow:w-[88%]',
  /** The check sits on the label's line: the checkbox item's indicator is centred on the row, not its top. */
  columnToggle: 'dshx:min-w-0 dshx:flex-1 dshx:[&>span:first-child]:top-1/2 dshx:[&>span:first-child]:size-4 dshx:[&>span:first-child]:-translate-y-1/2',
  /** 28 px arrows (44 px on a coarse pointer); a disabled arrow fades well below the live ones. */
  moveButton: 'dshx:text-muted-foreground dshx:pointer-coarse:size-11 dshx:disabled:opacity-25',
} as const

/** Whether the stored columns are the defaults: every status shown, in status order (Reset then has nothing to do). */
export const isDefaultBoardColumns = (preferences: { readonly order: readonly BacklogStatus[]; readonly hidden: readonly BacklogStatus[] }): boolean =>
  preferences.hidden.length === 0 &&
  boardStatuses.every((status, index) => preferences.order[index] === status) &&
  preferences.order.length === boardStatuses.length
