import { describe, expect, it } from 'vitest'
import { BoardView } from './board-view.js'

describe('Jobs board empty state', () => {
  it('always offers a next step: where jobs come from, the finished ones, or clearing what hid them', () => {
    expect(BoardView.emptyState({ nothingExists: true, scope: 'running', search: '', categories: [] })).toEqual({ text: 'noJobsAtAll', action: null })
    expect(BoardView.emptyState({ nothingExists: false, scope: 'running', search: '', categories: [] })).toEqual({
      text: 'noRunningJobs',
      action: 'showFinished',
    })
    expect(BoardView.emptyState({ nothingExists: false, scope: 'all', search: 'vite', categories: [] })).toEqual({ text: 'noJobs', action: 'clearFilters' })
  })
})
