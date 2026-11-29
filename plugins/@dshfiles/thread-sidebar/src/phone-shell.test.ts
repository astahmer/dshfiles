import { describe, expect, it } from 'vitest'
import { Destinations } from './destinations.js'
import { PendingPick, PhoneTopBarModel, SETTINGS_PANEL_ID } from './phone-shell.js'

const destinations = Destinations.resolve([
  { id: 'attention-inbox', label: 'Inbox', order: 1 },
  { id: 'jj-integration', label: 'JJ Integration: Thread integration', order: 2 },
  { id: 'diffs-review', label: 'pulls.review: Reviews', order: 3 },
  { id: 'dshfiles-memory-panel', label: 'Memory: Browser', order: 4 },
  { id: 'ai-accounts', label: 'AI Accounts: Accounts', order: 5 },
])
const find = (id: string) => {
  const found = destinations.find(destination => destination.id === id)
  if (found === undefined) throw new Error(`no ${id}`)
  return found
}
const base = { listOpen: false, moreOpen: false, destination: find('threads'), destinations, activePanelId: null, selectedThreadId: null } as const

describe('PendingPick', () => {
  it('stays pending until the stage Session moves, whatever it moves to', () => {
    expect(PendingPick.threadId({ pickedId: 'session-b', stageAtPick: 'session-a', stageSession: 'session-a' })).toBe('session-b')
    expect(PendingPick.threadId({ pickedId: 'session-b', stageAtPick: undefined, stageSession: undefined })).toBe('session-b')
    expect(PendingPick.threadId({ pickedId: 'session-b', stageAtPick: 'session-a', stageSession: 'session-b' })).toBeUndefined()
    // A new thread started after the pick moves the stage elsewhere: the pick no longer names it.
    expect(PendingPick.threadId({ pickedId: 'session-b', stageAtPick: 'session-a', stageSession: 'session-draft' })).toBeUndefined()
    expect(PendingPick.threadId({ pickedId: 'session-a', stageAtPick: 'session-a', stageSession: 'session-a' })).toBeUndefined()
    expect(PendingPick.threadId({ pickedId: undefined, stageAtPick: 'session-a', stageSession: 'session-a' })).toBeUndefined()
  })

  it('names a page-load thread link until the stage opens it, over the new-thread draft the stage holds meanwhile', () => {
    expect(PendingPick.threadId({ pickedId: undefined, stageAtPick: undefined, stageSession: 'session-draft', linkedId: 'session-linked' })).toBe(
      'session-linked',
    )
    expect(PendingPick.threadId({ pickedId: undefined, stageAtPick: undefined, stageSession: 'session-linked', linkedId: 'session-linked' })).toBeUndefined()
    // A tap after the page loaded wins over the link.
    expect(PendingPick.threadId({ pickedId: 'session-b', stageAtPick: 'session-draft', stageSession: 'session-draft', linkedId: 'session-linked' })).toBe(
      'session-b',
    )
  })
})

describe('PhoneTopBarModel', () => {
  it('names a thread on the stage and goes back to Threads, offering its panels', () => {
    expect(PhoneTopBarModel.resolve({ ...base, selectedThreadId: 'session-1', stageTitle: 'Fix the login race' })).toEqual({
      title: 'Fix the login race',
      back: { to: 'threads', label: 'Threads' },
      thread: true,
    })
  })

  it('returns a thread opened from the Inbox to the Inbox', () => {
    expect(PhoneTopBarModel.resolve({ ...base, selectedThreadId: 'session-1', stageTitle: 'Answer me', origin: { panelId: 'attention-inbox' } })).toEqual({
      title: 'Answer me',
      back: { to: 'page', panelId: 'attention-inbox', label: 'Inbox' },
      thread: true,
    })
    expect(PhoneTopBarModel.resolve({ ...base, selectedThreadId: 'session-1', origin: { panelId: 'diffs-review' } }).back).toEqual({
      to: 'page',
      panelId: 'diffs-review',
      label: 'Review',
    })
  })

  it('returns a page opened from the Settings page to Settings, not More (round ten R4)', () => {
    // AI accounts is a Settings-listed page; without an origin its Back is More, as before.
    const page = { ...base, activePanelId: 'ai-accounts' }
    expect(PhoneTopBarModel.resolve(page).back?.to).not.toBe('page')
    const fromSettings = { ...page, origin: { panelId: SETTINGS_PANEL_ID } }
    expect(PhoneTopBarModel.resolve(fromSettings).back).toEqual({ to: 'page', panelId: SETTINGS_PANEL_ID, label: 'Settings' })
    // Back to Settings, then Settings' own Back to More: two levels.
    expect(PhoneTopBarModel.depth(fromSettings)).toBe(2)
    // On the Settings page itself the origin is stale: Back stays More.
    expect(PhoneTopBarModel.resolve({ ...fromSettings, activePanelId: SETTINGS_PANEL_ID }).back).toEqual({ to: 'more', label: 'More' })
  })

  it('names a drilled Settings category and goes back to the category list, then More (round ten R4)', () => {
    const drilled = { ...base, activePanelId: SETTINGS_PANEL_ID, settingsCategory: 'AI accounts' }
    expect(PhoneTopBarModel.resolve(drilled)).toEqual({ title: 'AI accounts', back: { to: 'settings-list', label: 'Settings' }, thread: false })
    expect(PhoneTopBarModel.depth(drilled)).toBe(2)
    expect(PhoneTopBarModel.resolve({ ...drilled, settingsCategory: undefined }).back).toEqual({ to: 'more', label: 'More' })
  })

  it('calls a draft New thread and offers no panels until it is a thread', () => {
    expect(PhoneTopBarModel.resolve(base)).toEqual({ title: 'New thread', back: { to: 'threads', label: 'Threads' }, thread: false })
    expect(PhoneTopBarModel.resolve({ ...base, selectedThreadId: 'session-1', stageTitle: '  ' }).title).toBe('Thread')
  })

  it('names a thread picked in the list at once, over the draft or the previous thread still on the stage', () => {
    expect(PhoneTopBarModel.resolve({ ...base, pendingTitle: 'Fix the login race' })).toEqual({
      title: 'Fix the login race',
      back: { to: 'threads', label: 'Threads' },
      thread: true,
    })
    expect(PhoneTopBarModel.resolve({ ...base, selectedThreadId: 'session-1', stageTitle: 'Older thread', pendingTitle: 'Fix the login race' }).title).toBe(
      'Fix the login race',
    )
    expect(PhoneTopBarModel.resolve({ ...base, pendingTitle: '  ' }).title).toBe('New thread')
  })

  it('returns from a page to its destination list, named after the section', () => {
    expect(PhoneTopBarModel.resolve({ ...base, activePanelId: 'diffs-review' })).toEqual({
      title: 'Review',
      back: { to: 'land', label: 'Land' },
      thread: false,
    })
  })

  it('treats the Inbox page as the Inbox tab root: its name, no Back', () => {
    expect(PhoneTopBarModel.resolve({ ...base, activePanelId: 'attention-inbox' })).toEqual({ title: 'Inbox', back: null, thread: false })
  })

  it('returns from a single-page destination and from Settings to More', () => {
    expect(PhoneTopBarModel.resolve({ ...base, activePanelId: 'dshfiles-memory-panel' }).back).toEqual({ to: 'more', label: 'More' })
    expect(PhoneTopBarModel.resolve({ ...base, activePanelId: SETTINGS_PANEL_ID })).toEqual({
      title: 'Settings',
      back: { to: 'more', label: 'More' },
      thread: false,
    })
    expect(PhoneTopBarModel.resolve({ ...base, activePanelId: 'ai-accounts' })).toEqual({
      title: 'AI accounts',
      back: { to: 'more', label: 'More' },
      thread: false,
    })
  })

  it('counts one history level per Back between the screen and its tab root', () => {
    expect(PhoneTopBarModel.depth({ ...base, listOpen: true })).toBe(0)
    expect(PhoneTopBarModel.depth({ ...base, listOpen: true, moreOpen: true })).toBe(0)
    expect(PhoneTopBarModel.depth({ ...base, activePanelId: 'attention-inbox' })).toBe(0)
    expect(PhoneTopBarModel.depth({ ...base, selectedThreadId: 'session-1' })).toBe(1)
    // Land is a tab (unslop phone 24): its list is a root, like Threads and the Inbox.
    expect(PhoneTopBarModel.depth({ ...base, listOpen: true, destination: find('land') })).toBe(0)
    expect(PhoneTopBarModel.depth({ ...base, listOpen: true, destination: find('knowledge') })).toBe(1)
    expect(PhoneTopBarModel.depth({ ...base, activePanelId: SETTINGS_PANEL_ID })).toBe(1)
    // A page in the Land tab's list: page → Land.
    expect(PhoneTopBarModel.depth({ ...base, activePanelId: 'diffs-review' })).toBe(1)
    // A thread opened from the Inbox page sits one above that root; from the Review page, one above that page.
    expect(PhoneTopBarModel.depth({ ...base, selectedThreadId: 'session-1', origin: { panelId: 'attention-inbox' } })).toBe(1)
    expect(PhoneTopBarModel.depth({ ...base, selectedThreadId: 'session-1', origin: { panelId: 'diffs-review' } })).toBe(2)
  })

  it('shows the open list: tab roots have no Back, a destination opened from More goes back to More', () => {
    expect(PhoneTopBarModel.resolve({ ...base, listOpen: true })).toEqual({ title: 'Threads', back: null, thread: false })
    expect(PhoneTopBarModel.resolve({ ...base, listOpen: true, moreOpen: true })).toEqual({ title: 'More', back: null, thread: false })
    // Land is in the tab bar, so its list has no "Back to More" (unslop phone 24).
    expect(PhoneTopBarModel.resolve({ ...base, listOpen: true, destination: find('land') })).toEqual({ title: 'Land', back: null, thread: false })
    expect(PhoneTopBarModel.resolve({ ...base, listOpen: true, destination: find('knowledge') })).toEqual({
      title: 'Knowledge',
      back: { to: 'more', label: 'More' },
      thread: false,
    })
  })
})
