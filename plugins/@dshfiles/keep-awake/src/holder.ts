/**
 * Reference-counted inhibition: one inhibitor process is held while at least
 * one reason (a running turn, subagent or background job) is active, and the
 * only two edges that touch the OS are start (nothing held, something active)
 * and stop (something held, nothing active). More than one reason never starts
 * a second process, so a burst of turns costs one inhibitor.
 */
export interface HeldState {
  readonly reasons: ReadonlySet<string>
  readonly holding: boolean
}

export type HeldTransition = 'start' | 'stop' | 'keep'

export interface HeldStep {
  readonly state: HeldState
  readonly transition: HeldTransition
}

export const emptyHeld: HeldState = { reasons: new Set(), holding: false }

export const settleHeld = (input: { readonly state: HeldState; readonly reasons: readonly string[] }): HeldStep => {
  const reasons = new Set(input.reasons)
  if (reasons.size > 0 && !input.state.holding) return { state: { reasons, holding: true }, transition: 'start' }
  if (reasons.size === 0 && input.state.holding) return { state: { reasons, holding: false }, transition: 'stop' }
  return { state: { reasons, holding: input.state.holding }, transition: 'keep' }
}
