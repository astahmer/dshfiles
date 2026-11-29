import { CheckIcon } from 'lucide-react'

/**
 * The one selected-item mark (unslop round ten, DESIGN.md › Menus): a 16px check in the `control-on` ink, on the row's
 * trailing edge, centred on the row. Single-choice (radio) items, multi-choice (checkbox) items and select options all
 * draw it, so a menu never marks a choice four ways (check right, check left, pill plus check, dot). The seat is
 * reserved on every row (`pr-8`) so checking one never moves its label; the label starts on the plain item's edge.
 */
export const MENU_CHECK_ROW_CLASS = 'dshx:pr-8 dshx:pl-2'

/** The seat: absolute, so a trailing shortcut or count inside the row keeps its place; centred, never on the first line box. */
export const MENU_CHECK_SEAT_CLASS =
  'dshx:pointer-events-none dshx:absolute dshx:top-1/2 dshx:right-2 dshx:flex dshx:size-4 dshx:-translate-y-1/2 dshx:items-center dshx:justify-center'

/** The indicator element itself is a flex box, so the glyph never sits on an inline baseline above the label line. */
export const MENU_CHECK_INDICATOR_CLASS = 'dshx:flex dshx:size-4 dshx:items-center dshx:justify-center'

export function MenuCheckGlyph() {
  return <CheckIcon data-slot="menu-check" aria-hidden="true" className="dshx:size-4 dshx:text-control-on" />
}
