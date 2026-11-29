/**
 * The menu's own presentation of a source's rows (unslop round ten, `/` menu). The Host command source
 * (`dsh-client-ui-commands`, native) sections its rows as "Add" (File, Goal, Plan, Feedback) and "Commands"; only File
 * adds anything, so the menu shows them as one Commands group, File first. Its Compact glyph is a ring that reads as a
 * loading spinner in a menu that also draws loading states; the menu draws Compact with a fold glyph instead. A Host
 * command without a localized face (a plugin's `archive`, `diffs`) showed its lowercase id as its title (round 10b): it
 * reads as a sentence-case title, and the menu keeps the id as its muted slash hint. The rows' other words stay the
 * Host's (native, not changed here).
 */
import { FoldVerticalIcon } from '@dshfiles/plugin-ui/icons'
import type { IconProps } from '@deepseek-ai/dsh-client-ui-primitives'
import { createElement, type ReactElement } from 'react'
import type { InputTriggerCandidate } from '../types.js'

/** Compact: older history folded into a summary. */
const CompactIcon = (props: IconProps): ReactElement => {
  const glyph = { size: props.size ?? 14, strokeWidth: 1.5 }
  return createElement(FoldVerticalIcon, props.className === undefined ? glyph : { ...glyph, className: props.className })
}

/** The native Host command source's name. */
const HOST_COMMANDS = 'command'

/** The rows the native source puts under its "Add" section (`SECTION_ROWS.add` in dsh-client-ui-commands). */
const ADD_SECTION_ROWS: ReadonlySet<string> = new Set(['file', 'goal', 'plan', 'feedback'])

/** `diffs` → `Diffs`, `land-thread` → `Land thread`. */
const sentenceCase = (name: string): string => {
  const words = name.replace(/[-_]+/gu, ' ').trim()
  return words === '' ? name : words.charAt(0).toLocaleUpperCase() + words.slice(1)
}

export const MenuPresentation = {
  sentenceCase,
  /**
   * @param source - the source the rows came from.
   * @param items - the rows as the source answered.
   * @returns the rows the menu draws.
   */
  present: (source: string, items: readonly InputTriggerCandidate[]): readonly InputTriggerCandidate[] => {
    if (source !== HOST_COMMANDS) return items
    const commandsSection = items.find(item => item.section !== undefined && !ADD_SECTION_ROWS.has(item.name))?.section
    return items.map(item => {
      let row = item
      if (commandsSection !== undefined && row.section !== undefined && row.section !== commandsSection) row = { ...row, section: commandsSection }
      if (row.name === 'compact') row = { ...row, icon: CompactIcon }
      if (row.label === undefined) row = { ...row, label: sentenceCase(row.name) }
      return row
    })
  },
}
