import { describe, expect, it } from 'vitest'
import { ChildTurnGuard } from './child-turn-guard.ts'

describe('historical completed read-only child turns', () => {
  it.each([
    'Audit completed; no implementation was authorized for this read-only assignment. Full ledger and omissions delivered to lead for dispatch.',
    'Sent final findings to parent: real merge-SHA behavior remains unverified, not a proven integration blocker.',
    'No implementation edits yet. Awaiting bounded-cut approval and overlap clarification.',
  ])('returns the answer to parent judgment without forcing writes: %s', closingText => {
    const policy = ChildTurnGuard.normalize({})
    expect(
      ChildTurnGuard.verdict({
        policy,
        resumesUsed: 0,
        observation: { toolCalls: 23, fileChanges: 0, commits: 0, closingText },
      }),
    ).toBe('not-hand-back')
  })

  it('preserves bounded silent-quit recovery and does not turn prose into authority', () => {
    const policy = ChildTurnGuard.normalize({})
    const decide = (closingText: string, toolCalls = 0, resumesUsed = 0, fileChanges = 0) =>
      ChildTurnGuard.verdict({ policy, resumesUsed, observation: { closingText, toolCalls, fileChanges, commits: 0 } })
    expect(decide('')).toBe('resume')
    expect(decide('  ', 1, 1)).toBe('resume')
    expect(decide('', 1, 2)).toBe('budget-exhausted')
    expect(decide('', 3)).toBe('not-hand-back')
    expect(decide('', 0, 0, 1)).toBe('worked')
    for (const answer of ['Done.', 'Please reassign, I cannot complete this.', 'Not implemented: approval is pending.']) {
      expect(decide(answer)).toBe('not-hand-back')
      expect(decide(answer, 23, 2)).toBe('not-hand-back')
    }
    expect(policy.resumeMessage).toContain('only the assigned scope')
  })
})
