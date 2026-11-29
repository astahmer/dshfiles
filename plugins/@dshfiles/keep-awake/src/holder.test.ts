import { describe, expect, it } from '@effect/vitest'
import { emptyHeld, settleHeld } from './holder.js'

describe('reference-counted hold', () => {
  it('starts once for several reasons and stops only when the last one ends', () => {
    const first = settleHeld({ state: emptyHeld, reasons: ['turn:a'] })
    expect(first.transition).toBe('start')
    expect(first.state.holding).toBe(true)

    const second = settleHeld({ state: first.state, reasons: ['turn:a', 'job:j'] })
    expect(second.transition).toBe('keep')
    expect(second.state.holding).toBe(true)

    const third = settleHeld({ state: second.state, reasons: ['job:j'] })
    expect(third.transition).toBe('keep')

    const last = settleHeld({ state: third.state, reasons: [] })
    expect(last.transition).toBe('stop')
    expect(last.state.holding).toBe(false)

    // Idle stays idle: a tick with nothing running never restarts the inhibitor.
    expect(settleHeld({ state: last.state, reasons: [] }).transition).toBe('keep')
  })
})
