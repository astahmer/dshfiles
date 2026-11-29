// @vitest-environment jsdom
import { PluginQueryProvider, QueryClient } from '@dshfiles/plugin-ui/query'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EndpointStatus } from './endpoint-api.js'
import { EndpointControls } from './endpoint-section.js'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({ writeClipboard: async () => true }))
vi.mock('@dshfiles/dshx/client', async importOriginal => ({
  ...(await importOriginal<typeof import('@dshfiles/dshx/client')>()),
  useApi: () => ({}),
}))

const status: EndpointStatus = {
  path: '/mcp',
  localUrl: 'http://127.0.0.1:60218/mcp',
  lanUrl: null,
  lanEnabled: false,
  pluginTools: 'off',
  token: null,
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

const render = async (): Promise<void> => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () =>
    root.render(
      <PluginQueryProvider client={client}>
        <EndpointControls status={status} />
      </PluginQueryProvider>,
    ),
  )
}

describe('MCP endpoint settings', () => {
  it('explains both switches, and links LAN reachability to Network access instead of a second "LAN access" switch', async () => {
    await render()
    expect(container.textContent).not.toContain('LAN access</label>')
    const lan = container.querySelector<HTMLButtonElement>('[role="switch"]')
    const hint = document.getElementById(lan?.getAttribute('aria-describedby') ?? '')
    expect(container.querySelector(`label[for="${lan?.id ?? ''}"]`)?.textContent).toBe('Clients on other devices')
    expect(hint?.textContent).toContain('Accept MCP clients from other devices')
    const opened: unknown[] = []
    const listener = (event: Event): void => {
      if (event instanceof CustomEvent) opened.push(event.detail)
    }
    window.addEventListener('dshfiles:open-settings', listener)
    const link = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('LAN access in Network access'))
    await act(async () => link?.click())
    window.removeEventListener('dshfiles:open-settings', listener)
    expect(opened).toEqual([{ section: 'dshfiles-network-access' }])
    const tools = container.querySelector('[aria-label="Plugin tools"]')
    expect(document.getElementById(tools?.getAttribute('aria-describedby') ?? '')?.textContent).toContain('Which tools of other plugins')
  })

  it('keeps the client tabs on one row and never breaks a command inside a token', async () => {
    await render()
    const tabs = container.querySelector('[data-client-tabs]')
    expect(tabs?.className).toContain('dshx:flex-nowrap')
    expect(tabs?.className).not.toContain('dshx:flex-wrap')
    const code = container.querySelector('code')
    expect(code?.className).toContain('dshx:wrap-anywhere')
    expect(code?.className).not.toContain('dshx:break-all')
  })
})
