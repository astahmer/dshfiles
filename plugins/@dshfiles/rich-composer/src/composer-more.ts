/**
 * The composer bar's More (⋯) menu (polish pass b:r4et), published as the `@dshfiles/rich-composer/composer-more` dshx
 * module. Undo, rewind, redo and saved prompts are occasional verbs, so they leave the always-visible bar and become
 * labelled rows of one menu the composer owns. A plugin adds rows with `api.add(ComposerMoreItems, …)`; each row is plain
 * data (every plugin bundles its own menu primitives, so the composer draws the rows itself) and `select` asks the
 * plugin's own composer control, which stays mounted, to open its popover or dialog.
 *
 * Each plugin keeps its own channel from `select` to its control (a map of listeners by Session id).
 *
 * `ComposerBar` says whether the user pinned those controls back into the bar (Settings › Composer, the
 * `showComposerExtras` setting): while pinned, plugins draw their buttons as before and the More menu hides. A consumer
 * whose composer owner is absent (pending contract) keeps its buttons in the bar.
 *
 * The menu has three groups, in this order (unslop round ten): `compose` (what goes into the draft or how it is sent),
 * `history` (earlier prompts) and `turns` (undo, redo, rewind), drawn last. A row that throws work away sets
 * `destructive` and is drawn in the destructive style while it is available; a disabled row keeps the disabled look.
 * Older group names are read as one of these (`add`, `side`, `mode`, `send` → compose; `prompts` → history;
 * `destructive` → turns, destructive). Every row has an icon; a row without one gets a blank seat so the labels still
 * line up.
 *
 * Imports no provider and React only for a type: a plugin that adds a row depends on rich-composer, never the reverse
 * (docs/plugin-boundaries.md).
 */
import { defineContract, defineRegistry } from '@dshfiles/dshx/client'
import type { ComponentType } from 'react'

/** The menu's groups, drawn in this order. */
export type ComposerMoreGroup = 'compose' | 'history' | 'turns'

export interface ComposerMoreItem {
  /** Unique across plugins: the providing package plus a verb (`@dshfiles/session-undo.undo`). */
  readonly id: string
  /** Lower first; rows from one plugin keep their group together. */
  readonly order?: number
  /** The group the row sits in ({@link ComposerMoreGroup}; an older name is mapped, an unknown one goes before destructive). */
  readonly group?: ComposerMoreGroup | (string & {})
  /** The row's words: a verb in sentence case ("Undo last turn"). */
  readonly label: string
  /** The row's glyph, drawn at 16 px in the secondary ink (a lucide icon from the kit). */
  readonly icon?: ComponentType<{ readonly className?: string | undefined }>
  /**
   * Keys that do the same outside the menu, in the shortcut grammar (`Mod+Alt+/`, `Up`), drawn as the kit's KeyHint at
   * the row's end. Anything that grammar cannot read (a slash command such as `/prompts`) is not drawn.
   */
  readonly keys?: readonly string[]
  /** Read when the menu opens, for the composer of `sessionId`; false shows the row disabled. Absent: always available. */
  readonly available?: (sessionId: string) => boolean
  /**
   * Read when the menu opens; false leaves the row out (a verb with nothing to act on in this thread, such as reusing a
   * message on a draft that has none). Absent: always listed. Prefer `available` when the row should stay findable.
   */
  readonly visible?: (sessionId: string) => boolean
  /** The verb throws work away: drawn in the destructive style while available. */
  readonly destructive?: boolean
  /**
   * Run the verb in the composer of `sessionId`. Called once the menu has closed and unmounted, so a popover or dialog
   * it opens keeps focus and stays open; no extra deferral is needed.
   */
  readonly select: (sessionId: string) => void
}

export const ComposerMoreItems = defineRegistry<ComposerMoreItem>('@dshfiles/rich-composer.composer-more-item')

export interface ComposerBarPlacement {
  /** True while the user keeps undo, history and saved prompts in the bar (the `showComposerExtras` setting). */
  readonly pinned: () => boolean
  readonly subscribe: (listener: () => void) => () => void
}

export const ComposerBar = defineContract<ComposerBarPlacement>('@dshfiles/rich-composer.composer-bar', { owner: '@dshfiles/rich-composer' })
