// @vitest-environment jsdom
import { PluginQueryProvider, QueryClient } from '@dshfiles/plugin-ui/query'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IDLE_PAIRING, type BrowseStatus } from '../src/model.js'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  relativeTime: () => ({ unit: 'now', n: 0 }),
  writeClipboard: async () => true,
}))

const { BrowsePanel } = await import('../src/browse-panel.js')

const failed: BrowseStatus = {
  kind: 'failed',
  command: 'browse',
  message: 'browse status exited with code 1.',
  recovery: 'Run `browse status` in a terminal to see the error; `browse update` installs the latest version.',
  pairing: IDLE_PAIRING,
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  )
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

const render = async (status: BrowseStatus): Promise<void> => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const services = {
    status: async () => status,
    pairings: async () => ({ browsers: [], legacyCode: false }),
    startPairing: async () => status.pairing,
    cancelPairing: async () => status.pairing,
    revoke: async () => ({ revoked: true, message: '' }),
  }
  await act(async () =>
    root.render(
      <PluginQueryProvider client={client}>
        <BrowsePanel pollIntervalMs={60_000} services={services} />
      </PluginQueryProvider>,
    ),
  )
  await act(async () => new Promise(resolve => setTimeout(resolve, 0)))
}

describe('Browser page (round ten)', () => {
  it('is titled Browser with a description, on the kit Page, with one refresh control', async () => {
    await render(failed)
    const header = container.querySelector('[data-slot="page-header"]')
    expect(header?.querySelector('h1')?.textContent).toBe('Browser')
    expect(header?.textContent).toContain('The browser agents drive')
    const refreshes = [...container.querySelectorAll('button')].filter(button =>
      /check again|reload|check status/i.test(`${button.textContent} ${button.getAttribute('aria-label') ?? ''}`),
    )
    expect(refreshes).toHaveLength(1)
  })

  it('says what failed and what to do, with commands as code, instead of raw process output', async () => {
    await render(failed)
    const alert = container.querySelector('[data-browse-status="failed"]')
    expect(alert?.textContent).toContain('DSH could not read the browser relay')
    expect(alert?.textContent).not.toContain('exited with code')
    expect(alert?.textContent).not.toContain('`')
    expect([...(alert?.querySelectorAll('code') ?? [])].map(code => code.textContent)).toEqual(['browse status', 'browse update'])
  })
})
