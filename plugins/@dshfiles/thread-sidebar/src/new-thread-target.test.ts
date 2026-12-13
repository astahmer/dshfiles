import { describe, expect, it } from 'vitest'
import { NewThreadTargetModel } from './new-thread-target.js'

describe('the sidebar New thread target', () => {
  const known = ['workspace-a', 'workspace-b'] as const

  it('starts in the project the list is narrowed to', () => {
    expect(NewThreadTargetModel.scopedWorkspace('workspace-b', known)).toBe('workspace-b')
  })

  it('names no project for All projects or Unassigned', () => {
    expect(NewThreadTargetModel.scopedWorkspace(null, known)).toBeUndefined()
    expect(NewThreadTargetModel.scopedWorkspace('', known)).toBeUndefined()
  })

  it('ignores a project the Host no longer knows', () => {
    expect(NewThreadTargetModel.scopedWorkspace('workspace-gone', known)).toBeUndefined()
  })
})
