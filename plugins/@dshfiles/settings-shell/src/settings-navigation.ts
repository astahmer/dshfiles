/**
 * Settings' category list, for the column that draws it (council round 4 B1: one Settings navigation). Settings is one
 * page in the stage; while it shows, the side column lists its categories and the other Settings pages in one list,
 * and the page drops its own. Published as the `@dshfiles/settings-shell/settings-navigation` dshx module: importing it
 * loads none of the shell's runtime. Without a column that attaches (no thread sidebar, a collapsed column, a phone, a
 * docked Settings pane) the page keeps drawing its own list.
 */
import { defineContract, type Subscribable } from '@dshfiles/dshx/client'
import type { ComponentType } from 'react'

/** One row: a category of the Settings page, or a Settings page that opens in the stage. */
export interface SettingsNavigationItem {
  /** The entry id `select` takes. */
  readonly id: string
  readonly label: string
  /** A stage page this row opens instead of a category (Plugin market, Capabilities hub). */
  readonly opens?: string | undefined
  /** A stage page this category stands for (its link): the column lists the page once, here. */
  readonly page?: string | undefined
  /** The category only links `page`: it holds no settings of its own. */
  readonly linkOnly?: boolean | undefined
  /** While searching: how many settings it holds that match. */
  readonly count?: number | undefined
}

export interface SettingsNavigationGroup {
  readonly id: string
  /** Its heading; the first group (General) is named by its first row and draws none. */
  readonly label: string
  readonly items: readonly SettingsNavigationItem[]
}

export interface SettingsNavigationState {
  readonly groups: readonly SettingsNavigationGroup[]
  /** The Settings page is on the stage. */
  readonly open: boolean
  /** The category the page shows; undefined while searching, while closed, or before the list loads. */
  readonly activeId: string | undefined
  readonly searching: boolean
  /**
   * The category a person picked and the page shows alone on a phone (its name for a phone top bar); undefined on the
   * category list, while searching or while closed. Absent on a shell older than the phone bar.
   */
  readonly drilled?: { readonly id: string; readonly label: string } | undefined
}

/** Provided while `@dshfiles/settings-shell` runs. */
export interface SettingsNavigationService {
  readonly state: Subscribable<SettingsNavigationState>
  /** Show one category (opening the page when needed); a row with `opens` opens its stage page; while searching, a row
   * with matches scrolls the results to them. */
  select(id: string): void
  /** A column that draws this list says so while it shows; the page drops its own list until the release runs. */
  attach(): () => void
  /** Back from a picked category to the category list, as the page's own phone Back row does. Absent on older shells. */
  readonly back?: (() => void) | undefined
  /**
   * A phone top bar that names `drilled` and carries Back says so while it shows; the page then hides its own Back row
   * until the release runs, so a phone shows one header. Absent on older shells, which keep their row.
   */
  readonly attachPhoneBar?: (() => () => void) | undefined
  /**
   * The All / DSH / Plugins source filter (upstream #290), for the column to draw at the head of the list it narrows;
   * the page then draws none. Absent on a shell older than the filter.
   */
  readonly OriginFilter?: ComponentType | undefined
}

export const SettingsNavigation = defineContract<SettingsNavigationService>('@dshfiles/settings-shell.navigation', {
  owner: '@dshfiles/settings-shell',
})
