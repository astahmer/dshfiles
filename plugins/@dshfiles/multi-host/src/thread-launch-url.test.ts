import { describe, expect, test, vi } from 'vitest'
import { openRuntimeThread } from './open-remote-view.js'
import { threadViewUrl } from './thread-launch-url.js'

describe('thread view URL', () => {
  test('opens the exact owner origin even when a local Session and another runtime share the id', async () => {
    const tab = { location: { href: '' }, close: vi.fn(), opener: {} }
    const resolve = vi.fn(async ({ runtimeId, sessionId }: { runtimeId: string; sessionId: string }) => {
      const launchUrl = `${runtimeId === 'owner-b' ? 'http://127.0.0.1:4102' : 'http://127.0.0.1:4101'}/?token=fixture`
      return { launchUrl, threadUrl: threadViewUrl({ launchUrl, sessionId }) }
    })
    vi.stubGlobal('window', { open: vi.fn(() => tab), location: { hostname: '127.0.0.1' } })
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
