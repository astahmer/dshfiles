import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { CommandClaim, InputTriggerCandidate, InputTriggerSource } from '@dshfiles/input-trigger/client'

/**
 * The `/btw <question>` composer command. Args-tolerant: `/btw what is this?`
 * claims the whole line, bare `/btw` claims too so the hint shows. `matchClaim`
 * answers for a persisted chip without acting, so a restored `/btw ` draft keeps
 * its chip and its hint instead of decaying into literal text.
 */
export const createBtwSource = (input: {
  readonly label: string
  readonly description: string
  /** The menu heading over the row ("This thread"), like every other group of the `/` menu (round 10b). */
  readonly section: string
  readonly icon?: InputTriggerCandidate['icon']
  /** False while the composer has no thread to ask about yet (an unsent draft): the row is left out. */
  readonly available?: (sessionId: SessionId) => boolean
  readonly claimFor: (sessionId: SessionId) => CommandClaim
}): InputTriggerSource => ({
  trigger: '/',
  name: 'btw',
  showGroupTitle: false,
  async candidates(session, request) {
    if (input.available?.(session.sessionId) === false) return []
    const query = request.query.toLowerCase()
    if (request.position !== 'leading' || !('btw'.startsWith(query) || input.label.toLowerCase().startsWith(query))) return []
    return [
      {
        name: 'btw',
        label: input.label,
        description: input.description,
        section: input.section,
        ...(input.icon === undefined ? {} : { icon: input.icon }),
      },
    ]
  },
  onPick: pick => ({ claim: input.claimFor(pick.session.sessionId) }),
  async matchEnter(session, line) {
    return line === '/btw' || line.startsWith('/btw ') ? { claim: input.claimFor(session.sessionId) } : undefined
  },
  async matchClaim(session, token) {
    return token === '/btw' ? input.claimFor(session.sessionId) : undefined
  },
})
