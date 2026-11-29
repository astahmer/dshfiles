import { describe, expect, it } from 'vitest'
import type { AttentionItem } from './attention-api.js'
import { InboxSwipe, InboxView } from './inbox-view.js'

const item = (overrides: Partial<AttentionItem> = {}): AttentionItem => ({
  id: 'item-1',
  source: 'agent-questions.child-question',
  dedupeKey: 'q1',
  subject: { kind: 'session', id: 'session-1' },
  reason: 'A subagent asks',
  detail: null,
  severity: 'blocking',
  verbs: ['Answer', 'Open', 'Done', 'Snooze'],
  choices: [],
  fingerprint: 'f',
  createdAt: 1,
  openedAt: 1,
  updatedAt: 1,
  occurrences: 1,
  resolvedAt: null,
  doneAt: null,
  snoozedUntil: null,
  snoozeUntilChange: false,
  ...overrides,
})

describe('inbox view', () => {
  it('prints a Markdown question as two plain lines: the first paragraph, then the detail', () => {
    const question = item({
      source: 'agent-questions.native-question',
      reason:
        'Asks: Pick a layout for [the 0.2 release notes](https://example.test/notes)\n\nBoth drafts list the same **12 changes**:\n\n| Layout | Lines |\n| --- | ---: |\n| Grouped | 48 |\n\n```html preview Lines per layout\n<style>body{margin:8px',
      detail: 'Options: Grouped by plugin · One flat list. Open the thread to choose.',
    })
    expect(InboxView.textOf(question)).toEqual({
      reason: 'Asks: Pick a layout for the 0.2 release notes',
      detail: 'Options: Grouped by plugin · One flat list. Open the thread to choose.',
    })
    // A plan under review is Markdown too: its words, without the markers.
    expect(
      InboxView.textOf(item({ reason: 'Asks: Approve this plan?', detail: '## Plan\n\n1. Rename `session` to **thread**\n\nOpen the thread.' })).detail,
    ).toBe('Plan Rename session to thread Open the thread.')
    // A reason with no prose at all still says something, and an absent detail stays absent.
    expect(InboxView.textOf(item({ reason: '```ts\nconst a = 1\n```', detail: null }))).toEqual({ reason: 'Subagent question', detail: null })
  })

  it('never offers canned replies on an item that waits on a question', () => {
    // A thread question the Inbox cannot answer in place: its form is still open in the thread.
    const openForm = item({ source: 'agent-questions.native-question', verbs: ['Open', 'Done', 'Snooze', 'MuteSource'] })
    expect(InboxView.offersQuickReplies(openForm, 'needs-you')).toBe(false)
    // A subagent question, and any item a provider marks answerable, with or without choices.
    expect(InboxView.offersQuickReplies(item(), 'needs-you')).toBe(false)
    expect(InboxView.offersQuickReplies(item({ source: 'acme.poll', verbs: ['Answer', 'Open'] }), 'needs-you')).toBe(false)
    // A failed turn still takes one: a queued prompt is how the user moves that thread.
    const failedTurn = item({ source: 'thread-sidebar.finished-turn', severity: 'failed', verbs: ['Retry', 'Open', 'Done'] })
    expect(InboxView.offersQuickReplies(failedTurn, 'needs-you')).toBe(true)
    expect(InboxView.offersQuickReplies(failedTurn, 'closed')).toBe(false)
    expect(InboxView.offersQuickReplies(item({ source: 'thread-sidebar.finished-turn', severity: 'ready', verbs: ['Open'] }), 'other')).toBe(false)
    expect(
      InboxView.offersQuickReplies(item({ source: 'backlog.attention', subject: { kind: 'backlog-item', id: 'b:1' }, verbs: ['Open'] }), 'needs-you'),
    ).toBe(false)
  })

  it('offers the reopen path for done and snoozed items, unmute for muted ones, and nothing for resolved ones', () => {
    expect(InboxView.undoOf(item({ doneAt: 5 }), 'closed')).toBe('reopen')
    expect(InboxView.undoOf(item({ snoozeUntilChange: true }), 'snoozed')).toBe('unsnooze')
    expect(InboxView.undoOf(item(), 'muted')).toBe('unmute')
    expect(InboxView.undoOf(item({ resolvedAt: 5 }), 'closed')).toBeNull()
    expect(InboxView.undoOf(item(), 'needs-you')).toBeNull()
  })

  it('turns snooze choices into a time or an until-it-changes target', () => {
    const now = new Date(2026, 10, 4, 13, 0, 0).getTime()
    expect(InboxView.snoozeTarget('hour', now)).toEqual({ until: now + 3_600_000 })
    expect(InboxView.snoozeTarget('change', now)).toEqual({ untilChange: true })
    const tomorrow = InboxView.snoozeTarget('tomorrow', now)
    expect('until' in tomorrow && new Date(tomorrow.until).getHours()).toBe(9)
  })

  it('takes only the still-open items whose provider offers Resume for a bulk resume', () => {
    const resumable = item({ id: 'resumable', verbs: ['Resume', 'Open', 'Done', 'Snooze', 'MuteSource'] })
    const answered = item({ id: 'answered' })
    const done = item({ id: 'done', verbs: ['Resume', 'Open'], doneAt: 5 })
    const resolved = item({ id: 'resolved', verbs: ['Resume', 'Open'], resolvedAt: 5 })
    expect(InboxView.resumableIds([resumable, answered, done, resolved])).toEqual(['resumable'])
  })

  it('names known sources in words and keeps unknown ids', () => {
    expect(InboxView.sourceLabel('agent-questions.child-question')).toBe('Subagent question')
    expect(InboxView.sourceLabel('jj-integration.ready-to-land')).toBe('Ready to land')
    expect(InboxView.sourceLabel('hmr-gate.deferred-update')).toBe('Restart needed')
    expect(InboxView.sourceLabel('custom.source')).toBe('custom.source')
  })

  it('leads with the thread or item a ready item is about, not with its source sentence', () => {
    const readyToLand = item({
      source: 'jj-integration.ready-to-land',
      severity: 'ready',
      subject: { kind: 'session', id: 'session-2' },
      verbs: ['Land', 'Open', 'Done', 'Snooze'],
      reason: '“Ship the picker” is ready to land: 2 described revisions not on the bookmark yet.',
    })
    expect(InboxView.subjectTitleOf(readyToLand, () => 'Ship the picker')).toBe('Ship the picker')
    expect(InboxView.openActionOf(readyToLand)).toBe('thread')

    const finishedTurn = item({
      source: 'thread-sidebar.finished-turn',
      severity: 'ready',
      verbs: ['Open', 'Done', 'Snooze'],
      reason: 'Turn finished; ready to review.',
    })
    expect(InboxView.openActionOf(finishedTurn)).toBe('review')

    const approval = item({
      source: 'thread-sidebar.approval',
      severity: 'blocking',
      verbs: ['Open', 'Snooze', 'MuteSource'],
      reason: 'Approve: Force-push main',
    })
    expect(InboxView.openActionOf(approval)).toBe('approval')
    expect(InboxView.offersQuickReplies(approval, 'needs-you')).toBe(false)
    expect(InboxView.sourceLabel(approval.source)).toBe('Approval')

    const waitingItem = item({
      source: 'backlog.attention',
      severity: 'ready',
      subject: { kind: 'backlog-item', id: '603', label: 'Make Other actionable' },
      verbs: ['Done', 'Snooze'],
      reason: 'b:kh4b Make Other actionable is waiting.',
    })
    expect(InboxView.subjectTitleOf(waitingItem, () => 'unused')).toBe('Make Other actionable')
    expect(InboxView.openActionOf(waitingItem)).toBe('subject')
  })
})

describe('InboxSwipe', () => {
  it('maps left to Done and right to Snooze, and never to Land, Approve or an answer', () => {
    const verbs = ['Done', 'Snooze', 'Land', 'Approve', 'Answer']
    expect(InboxSwipe.verb({ verbs }, 'needs-you', 'left')).toBe('done')
    expect(InboxSwipe.verb({ verbs }, 'other', 'right')).toBe('snooze')
    expect(InboxSwipe.verb({ verbs: ['Land', 'Approve', 'Answer'] }, 'needs-you', 'left')).toBeUndefined()
    expect(InboxSwipe.verb({ verbs: ['Land', 'Approve', 'Answer'] }, 'needs-you', 'right')).toBeUndefined()
  })
  it('does nothing on closed or muted items, and a snoozed item does not snooze again', () => {
    expect(InboxSwipe.verb({ verbs: ['Done', 'Snooze'] }, 'closed', 'left')).toBeUndefined()
    expect(InboxSwipe.verb({ verbs: ['Done', 'Snooze'] }, 'muted', 'right')).toBeUndefined()
    expect(InboxSwipe.verb({ verbs: ['Done', 'Snooze'] }, 'snoozed', 'right')).toBeUndefined()
    expect(InboxSwipe.verb({ verbs: ['Done', 'Snooze'] }, 'snoozed', 'left')).toBe('done')
  })
})

describe('a subagent question in its parent thread', () => {
  const choices = [
    { id: 'deploy', label: 'Deploy', recommended: true },
    { id: 'wait', label: 'Wait' },
  ]
  const childQuestion = item({ id: 'child', subject: { kind: 'session', id: 'parent' }, reason: 'A subagent asks: Deploy the release now?', choices })

  it('is answerable where Answer lands: the parent thread lists it with its options', () => {
    expect(InboxView.threadQuestions([childQuestion, item({ id: 'elsewhere', choices })], 'parent')).toEqual([childQuestion])
  })

  it('leaves out what the thread already shows or cannot answer', () => {
    // The native question card takes the composer seat in its own thread; a second copy would be noise.
    const native = item({ id: 'native', source: 'agent-questions.native-question', subject: { kind: 'session', id: 'parent' }, choices })
    const noChoices = item({ id: 'free-text', subject: { kind: 'session', id: 'parent' }, choices: [] })
    const answered = item({ id: 'answered', subject: { kind: 'session', id: 'parent' }, choices, resolvedAt: 5 })
    const done = item({ id: 'done', subject: { kind: 'session', id: 'parent' }, choices, doneAt: 5 })
    expect(InboxView.threadQuestions([native, noChoices, answered, done], 'parent')).toEqual([])
  })
})

describe('inbox row status', () => {
  it('draws Ready (green) only for finished work; a waiting backlog item or a restart notice stays quiet', () => {
    expect(InboxView.statusOf(item({ severity: 'ready', subject: { kind: 'session', id: 'session-1' } }), 'other')).toBe('ready')
    expect(InboxView.statusOf(item({ severity: 'ready', subject: { kind: 'workspace', id: '/repo/ws' } }), 'other')).toBe('ready')
    expect(InboxView.statusOf(item({ severity: 'ready', subject: { kind: 'backlog-item', id: '12' } }), 'other')).toBe('idle')
    expect(InboxView.statusOf(item({ severity: 'ready', subject: { kind: 'host', id: 'local' } }), 'other')).toBe('idle')
    expect(InboxView.statusOf(item({ severity: 'blocking' }), 'needs-you')).toBe('needs-you')
    expect(InboxView.statusOf(item({ severity: 'failed' }), 'needs-you')).toBe('failed')
    expect(InboxView.statusOf(item({ severity: 'ready' }), 'closed')).toBe('done')
  })
})
