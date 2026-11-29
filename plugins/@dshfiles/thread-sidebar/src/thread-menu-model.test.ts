import { describe, expect, it } from 'vitest'
import {
  THREAD_MENU_COPY,
  THREAD_MENU_MORE,
  THREAD_MENU_OPEN_IN,
  THREAD_MENU_READING,
  THREAD_MENU_TOP,
  ThreadMenuModel,
  type ThreadMenuEntryId,
} from './thread-menu-model.js'

const EVERY_ENTRY: ReadonlySet<ThreadMenuEntryId> = new Set<ThreadMenuEntryId>([
  ...THREAD_MENU_READING,
  ...THREAD_MENU_TOP,
  ...THREAD_MENU_OPEN_IN,
  ...THREAD_MENU_COPY,
  ...THREAD_MENU_MORE.flat(),
])
/** What the thread list's row menu can run: everything but the open thread's own tools. */
const ROW: ReadonlySet<ThreadMenuEntryId> = new Set(
  [...EVERY_ENTRY].filter(id => !['find', 'turns', 'thread-views', 'native-open-in', 'copy-markdown'].includes(id)),
)

describe('the thread menu layout', () => {
  it('keeps the top level short: the lifecycle verbs, three common ones and one row per submenu', () => {
    // The row menu was 18 flat rows. Nothing is removed: the rest sits under Open in, Copy and More.
    const menu = ThreadMenuModel.layout({ offered: ROW, archived: false, phone: false })
    expect(menu.top).toEqual(['pin', 'done', 'snooze', 'rename', 'side-panel', 'copy-link'])
    expect(ThreadMenuModel.topLevelCount(menu)).toBe(9)
    const everywhere: ThreadMenuEntryId[] = [...menu.reading, ...menu.top, ...menu.openIn, ...menu.copy, ...menu.more.flat()]
    expect([...ROW].filter(id => id !== 'restore' && !everywhere.includes(id))).toEqual([])
  })

  it('orders the row menu and the header menu the same way', () => {
    const header = new Set<ThreadMenuEntryId>([
      'find',
      'pin',
      'done',
      'snooze',
      'rename',
      'side-panel',
      'copy-link',
      'continue-in',
      'copy-id',
      'turns',
      'mute',
      'referenced-by',
      'archive',
    ])
    const headerMenu = ThreadMenuModel.layout({ offered: header, archived: false, phone: false })
    const rowMenu = ThreadMenuModel.layout({ offered: ROW, archived: false, phone: false })
    const shared = (ids: readonly ThreadMenuEntryId[]): ThreadMenuEntryId[] => ids.filter(id => header.has(id) && ROW.has(id))
    // Round ten: the header offers the row's whole top level, Rename and Show in thread panel included.
    expect(headerMenu.top).toEqual(rowMenu.top)
    // Find in thread and Turns read the thread on screen: their own group heads the header's menu; the row has neither.
    expect(headerMenu.reading).toEqual(['find', 'turns'])
    expect(headerMenu.more.flat()).not.toContain('turns')
    expect(rowMenu.reading).toEqual([])
    expect(shared(headerMenu.more.flat())).toEqual(shared(rowMenu.more.flat()))
    // Archive closes the thread for good, so it is the last row of More in both.
    expect(headerMenu.more.at(-1)).toEqual(['archive'])
    expect(rowMenu.more.at(-1)).toEqual(['archive'])
  })

  it('leaves out what needs a side panel on the phone shell', () => {
    const menu = ThreadMenuModel.layout({ offered: ROW, archived: false, phone: true })
    expect(menu.top).not.toContain('side-panel')
    expect(menu.openIn).not.toContain('side-panel-views')
    expect(ThreadMenuModel.topLevelCount(menu)).toBe(8)
  })

  it('shows no single-key hint on a touch device', () => {
    expect(ThreadMenuModel.keyHint('P', false)).toBe('P')
    expect(ThreadMenuModel.keyHint('P', true)).toBeUndefined()
    expect(ThreadMenuModel.keyHint('Mod+F', true)).toBeUndefined()
  })

  it('offers Keep screen on only on a touch device with Screen Wake Lock, and names the next tap', () => {
    expect(ThreadMenuModel.keepAwakeLabel({ coarsePointer: false, available: true, on: false })).toBeUndefined()
    expect(ThreadMenuModel.keepAwakeLabel({ coarsePointer: true, available: false, on: false })).toBeUndefined()
    expect(ThreadMenuModel.keepAwakeLabel({ coarsePointer: true, available: true, on: false })).toBe('threadSidebarKeepScreenOn')
    expect(ThreadMenuModel.keepAwakeLabel({ coarsePointer: true, available: true, on: true })).toBe('threadSidebarAllowScreenSleep')
    // Offered, it sits with the alert and read-state verbs under More, archived or not.
    for (const archived of [false, true]) {
      const menu = ThreadMenuModel.layout({ offered: new Set<ThreadMenuEntryId>(['mute', 'keep-awake']), archived, phone: true })
      expect(menu.more).toEqual([['mute', 'keep-awake']])
    }
    expect(ThreadMenuModel.layout({ offered: new Set<ThreadMenuEntryId>(['mute']), archived: false, phone: true }).more.flat()).not.toContain('keep-awake')
  })

  it('offers an archived thread Restore instead of the lifecycle verbs that no longer apply', () => {
    const menu = ThreadMenuModel.layout({ offered: ROW, archived: true, phone: false })
    expect(menu.top).toEqual(['restore', 'rename', 'copy-link'])
    expect(menu.more.flat()).not.toContain('archive')
    expect(ThreadMenuModel.layout({ offered: ROW, archived: false, phone: false }).top).not.toContain('restore')
  })
})
