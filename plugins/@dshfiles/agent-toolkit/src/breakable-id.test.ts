import { describe, expect, it } from 'vitest'
import { idSegments } from './breakable-id.js'

describe('idSegments', () => {
  it('breaks a tool id after its separators and keeps every character', () => {
    expect(idSegments('activity_timeline_attention')).toEqual(['activity_', 'timeline_', 'attention'])
    expect(idSegments('mcp__github__list_issues')).toEqual(['mcp__', 'github__', 'list_', 'issues'])
    expect(idSegments('@dshfiles/agent-toolkit').join('')).toBe('@dshfiles/agent-toolkit')
    expect(idSegments('plain')).toEqual(['plain'])
  })
})
