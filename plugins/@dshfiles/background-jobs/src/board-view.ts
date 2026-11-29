import { jobCategoryValues, type JobCategory } from './classify.js'
import type { JobBoard } from './types.js'

/** The empty list's sentence and its one action, both as message keys. */
export interface BoardEmptyState {
  readonly text: 'noJobsAtAll' | 'noRunningJobs' | 'noJobs'
  readonly action: 'showFinished' | 'clearFilters' | null
}

/** What the Jobs board shows when there is little or nothing to show. */
export class BoardView {
  /** A category filter is offered only for a category that has jobs, plus any selected one so its filter can be cleared. */
  static readonly shownCategories = (input: {
    readonly counts: JobBoard['categoryCounts'] | undefined
    readonly selected: readonly JobCategory[]
  }): readonly JobCategory[] => jobCategoryValues.filter(category => (input.counts?.[category] ?? 0) > 0 || input.selected.includes(category))

  /**
   * No job exists at all, as opposed to none matching the view. The board's counts cover every scope but follow the
   * search and category filters, so the answer is only known while neither is set.
   */
  static readonly nothingExists = (input: {
    readonly board: Pick<JobBoard, 'runningCount' | 'finishedCount'> | undefined
    readonly search: string
    readonly categories: readonly JobCategory[]
  }): boolean =>
    input.board !== undefined && input.search.trim() === '' && input.categories.length === 0 && input.board.runningCount + input.board.finishedCount === 0

  /**
   * An empty list always says what to do next (DESIGN.md empty state: one sentence, at most one action). With no job
   * at all it says where jobs come from; with none working it offers the finished ones; otherwise it clears the
   * search and filters that hid the rest.
   */
  static readonly emptyState = (input: {
    readonly nothingExists: boolean
    readonly scope: 'running' | 'finished' | 'all'
    readonly search: string
    readonly categories: readonly JobCategory[]
  }): BoardEmptyState => {
    if (input.nothingExists) return { text: 'noJobsAtAll', action: null }
    if (input.scope === 'running' && input.search.trim() === '' && input.categories.length === 0) return { text: 'noRunningJobs', action: 'showFinished' }
    return { text: 'noJobs', action: 'clearFilters' }
  }
}
