import { describe, expect, it } from 'vitest'
import { FinishedTurnAttention } from './inbox-provider.js'
import { EMPTY_PENDING_APPROVALS, PendingApprovalsModel } from './pending-approvals.js'
import type { SessionEvent } from './session-events.js'

/** A synthetic secret: it stands for a token or a private path an agent's call can name. */
const CANARY = 'canary-7f3e2a91'

interface FoldedEventData {
  readonly callId?: string
  readonly name?: string
  readonly arguments?: string
  readonly id?: string
  readonly toolName?: string
  readonly reason?: string
}

const at = (type: string, data: FoldedEventData, seq: number): SessionEvent => ({
  sessionId: 'thread-a',
  origin: undefined,
  parentSessionId: undefined,
  // SAFETY: the fold reads `type`, `time` and the decoded `data` of each event; this builds that exact shape.
  event: { type, seq, time: 1_000 + seq, data } as SessionEvent['event'],
})

/** Two asks: a command carrying a token, and a write to a private path; each with a description or a reason naming it. */
const asks = [
  at(
    'tool/call',
    {
      callId: 'call-1',
      name: 'bash',
      arguments: JSON.stringify({ command: `curl -H "Authorization: Bearer ${CANARY}" https://example.test`, description: `Upload with ${CANARY}` }),
    },
    1,
  ),
  at('approval/asked', { id: 'ask-1', toolName: 'bash', callId: 'call-1', reason: `network access for ${CANARY}` }, 2),
  at('tool/call', { callId: 'call-2', name: 'write', arguments: JSON.stringify({ file_path: `/home/user/.ssh/${CANARY}` }) }, 3),
  at('approval/asked', { id: 'ask-2', toolName: 'write', callId: 'call-2' }, 4),
]

describe('a pending approval in the generic Inbox', () => {
  // The drafts are all this provider sends to attention.reconcile: the Inbox stores them, attention_list returns them
  // (Closed included) and web push reads its body from their reason. Arguments stay on the thread's approval card.
  it('publishes the tool name only, never the command, path, description or reason', () => {
    const approvals = PendingApprovalsModel.listOf(asks.reduce(PendingApprovalsModel.apply, EMPTY_PENDING_APPROVALS))
    // The canary is held for the scoped approval card.
    expect(JSON.stringify(approvals)).toContain(CANARY)
    const drafts = FinishedTurnAttention.approvalDraftsOf(approvals)
    expect(JSON.stringify(drafts)).not.toContain(CANARY)
    expect(drafts.map(draft => draft.reason).toSorted()).toEqual(['Approve: bash', 'Approve: write'])
    expect(drafts.every(draft => draft.detail === undefined)).toBe(true)
  })
})
