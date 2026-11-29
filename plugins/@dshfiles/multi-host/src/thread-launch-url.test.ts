import { describe, expect, test, vi } from 'vitest'
import { openRuntimeThread } from './open-remote-view.js'
import { threadViewUrl } from './thread-launch-url.js'

describe('thread view URL', () => {
  test.each(['192.0.2.10', 'manager.example'])('declines a manager page on %s without a popup or lease', async hostname => {
    const resolve = vi.fn(async () => ({ launchUrl: 'http://127.0.0.1:4102/?token=fixture' }))
    const open = vi.fn(() => ({ location: { href: '' }, close: vi.fn() }))
    vi.stubGlobal('window', { open, location: { hostname, protocol: 'http:' } })
    try {
      expect(await openRuntimeThread({ runtimeId: 'owner-b', sessionId: 'same-session', resolve })).toBe(false)
      expect(open).not.toHaveBeenCalled()
      expect(resolve).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })
  test('closes the popup rather than claiming an exact thread when the tunnel uses a different hostname', async () => {
    const tab = { location: { href: '' }, close: vi.fn(), opener: {} }
    const launchUrl = 'http://127.0.0.1:4102/?token=fixture'
    const resolve = vi.fn(async () => ({ launchUrl, threadUrl: threadViewUrl({ launchUrl, sessionId: 'same-session' }) }))
    const fetch = vi.fn()
    vi.stubGlobal('window', { open: () => tab, location: { hostname: 'localhost', protocol: 'http:' } })
    vi.stubGlobal('fetch', fetch)
    try {
      expect(await openRuntimeThread({ runtimeId: 'owner-b', sessionId: 'same-session', resolve })).toBe(false)
      expect(fetch).not.toHaveBeenCalled()
      expect(tab.location.href).toBe('')
      expect(tab.close).toHaveBeenCalledOnce()
    } finally {
      vi.unstubAllGlobals()
    }
  })
  test.each(['wrong session', 'wrong origin', 'sign-in failed'] as const)('does not navigate to the launch homepage when %s', async failure => {
    const tab = { location: { href: '' }, close: vi.fn(), opener: {} }
    const launchUrl = 'http://127.0.0.1:4102/?token=fixture'
    const resolve = vi.fn(async () => ({
      launchUrl,
      threadUrl:
        failure === 'wrong origin'
          ? 'http://127.0.0.1:4101/?thread=same-session'
          : threadViewUrl({ launchUrl, sessionId: failure === 'wrong session' ? 'different' : 'same-session' }),
    }))
    const fetch = vi.fn(async () => {
      throw new Error('Owner unreachable')
    })
    vi.stubGlobal('window', { open: () => tab, location: { hostname: '127.0.0.1', protocol: 'http:' } })
    vi.stubGlobal('fetch', fetch)
    try {
      expect(await openRuntimeThread({ runtimeId: 'owner-b', sessionId: 'same-session', resolve })).toBe(false)
      expect(fetch).toHaveBeenCalledTimes(failure === 'sign-in failed' ? 1 : 0)
      expect(tab.location.href).toBe('')
      expect(tab.close).toHaveBeenCalledOnce()
    } finally {
      vi.unstubAllGlobals()
    }
  })
  test('opens the exact owner origin even when a local Session and another runtime share the id', async () => {
    const tab = { location: { href: '' }, close: vi.fn(), opener: {} }
    const resolve = vi.fn(async ({ runtimeId, sessionId }: { runtimeId: string; sessionId: string }) => {
      const launchUrl = `${runtimeId === 'owner-b' ? 'http://127.0.0.1:4102' : 'http://127.0.0.1:4101'}/?token=fixture`
      return { launchUrl, threadUrl: threadViewUrl({ launchUrl, sessionId }) }
    })
    vi.stubGlobal('window', { open: vi.fn(() => tab), location: { hostname: '127.0.0.1', protocol: 'http:' } })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null)),
    )
    try {
      expect(await openRuntimeThread({ runtimeId: 'owner-b', sessionId: 'same-session', resolve })).toBe(true)
      expect(resolve).toHaveBeenCalledExactlyOnceWith({ runtimeId: 'owner-b', sessionId: 'same-session' })
      expect(tab.location.href).toBe('http://127.0.0.1:4102/?thread=same-session')
      expect(tab.opener).toBeNull()
      const refused = vi.fn(async () => {
        throw new Error('owner-b gone')
      })
      expect(await openRuntimeThread({ runtimeId: 'owner-b', sessionId: 'same-session', resolve: refused })).toBe(false)
      expect(refused).toHaveBeenCalledExactlyOnceWith({ runtimeId: 'owner-b', sessionId: 'same-session' })
      expect(tab.close).toHaveBeenCalledOnce()
    } finally {
      vi.unstubAllGlobals()
    }
  })
  test('drops the sign-in token and selects the thread', () => {
    const url = new URL(threadViewUrl({ launchUrl: 'http://127.0.0.1:4100/?token=abc#x', sessionId: 'session-1 x' }))
    expect(url.searchParams.get('token')).toBeNull()
    expect(url.hash).toBe('')
    expect(url.origin).toBe('http://127.0.0.1:4100')
    expect(url.searchParams.get('thread')).toBe('session-1 x')
  })
})
