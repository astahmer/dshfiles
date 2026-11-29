// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_THREAD_NOTIFICATION_CATEGORIES, storedNotificationsMuted } from './thread-notifications.js'

vi.mock('@dshfiles/dshx/client', async importOriginal => ({
  ...(await importOriginal<typeof import('@dshfiles/dshx/client')>()),
  usePlugin: () => ({ notifications: { permission: 'default', requestPermission: async () => 'default' } }),
}))

const { ThreadNotificationSettings } = await import('./thread-notification-settings.js')

afterEach(() => {
  cleanup()
  localStorage.clear()
})

// SAFETY: the settings only print keys, so the identity translator covers every key they ask for.
const t = ((key: string) => key) as Parameters<typeof ThreadNotificationSettings>[0]['t']

const mount = () => {
  const onChange = vi.fn()
  render(
    <ThreadNotificationSettings
      categories={DEFAULT_THREAD_NOTIFICATION_CATEGORIES}
      notificationPlacement="top-right"
      notificationDurationSeconds={5}
      onChange={onChange}
      onPresentationChange={vi.fn()}
      t={t}
    />,
  )
  return { onChange }
}

describe('Settings › Thread notifications controls (round ten)', () => {
  it('draws position, timeout and delivery as kit selects, each with its chevron', () => {
    mount()
    // They were outline buttons opening a menu, with no chevron, so they read as text fields.
    const selects = screen.getAllByRole('combobox')
    // Position and timeout, then one Delivery per category.
    expect(selects.length).toBeGreaterThanOrEqual(2 + 6)
    for (const select of selects) expect(select.querySelector('svg.lucide-chevron-down')).not.toBeNull()
    expect(screen.getByRole('combobox', { name: 'threadSidebarNotificationPlacement' }).textContent).toContain('threadSidebarNotificationTopRight')
  })

  it('plays a sound through a kit switch, not a 16px checkbox', () => {
    const { onChange } = mount()
    expect(screen.queryAllByRole('checkbox')).toEqual([])
    const sound = screen.getByRole('switch', { name: 'threadSidebarTurnFinished: threadSidebarNotificationSound' })
    fireEvent.click(sound)
    expect(onChange).toHaveBeenCalled()
  })

  it('shows Snooze notifications on while it is on, under one label', () => {
    mount()
    const snooze = screen.getByRole('button', { name: 'threadSidebarSnoozeNotifications' })
    expect(snooze.getAttribute('data-state')).toBe('off')
    fireEvent.click(snooze)
    expect(storedNotificationsMuted.get()).toBe(true)
    expect(screen.getByRole('button', { name: 'threadSidebarSnoozeNotifications' }).getAttribute('data-state')).toBe('on')
  })
})
