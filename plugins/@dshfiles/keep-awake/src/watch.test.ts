import { describe, expect, it } from '@effect/vitest'
import { RuntimeWatch } from './watch.js'

describe('what keeps the machine awake', () => {
  it('counts running turns, subagents and background jobs, and nothing that already settled', () => {
    const reasons = RuntimeWatch.activeReasons({
      agents: [
        { id: 'session-a', status: 'running' },
        { id: 'session-b', status: 'idle' },
        { id: 'subagent-c', status: 'running' },
      ],
      jobs: [
        { id: 'bash-1', status: 'running' },
        { id: 'bash-2', status: 'stopping' },
        { id: 'bash-3', status: 'completed' },
      ],
    })
    expect(reasons).toEqual(['turn:session-a', 'turn:subagent-c', 'job:bash-1', 'job:bash-2'])
  })

  it('settles nothing while the setting is off, so the inhibitor is released', () => {
    const snapshot = { agents: [{ id: 'session-a', status: 'running' }], jobs: [] }
    expect(RuntimeWatch.settleReasons({ enabled: true, snapshot })).toEqual(['turn:session-a'])
    expect(RuntimeWatch.settleReasons({ enabled: false, snapshot })).toEqual([])
  })
})
