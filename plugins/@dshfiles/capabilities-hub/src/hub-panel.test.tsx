// @vitest-environment jsdom

import { PluginQueryProvider, QueryClient } from '@dshfiles/plugin-ui/query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  registryList: vi.fn(async () => ({
    apis: [],
    tools: [],
    skills: [
      { name: 'plugin-ui', description: '', provider: '', source: 'project-agents', modelInvocable: true },
      { name: 'antislop', description: '', provider: '', source: 'user-agents', modelInvocable: true },
    ],
  })),
  mcpList: vi.fn(async () => ({
    servers: [
      {
        id: 'gh',
        name: 'GitHub',
        serverName: 'github',
        enabled: true,
        transport: 'streamable-http',
        url: 'https://api.githubcopilot.com/mcp/',
        credentialReferences: [],
        configuration: 'ready',
        clientLifecycle: 'loaded',
        localProcess: 'not-configured',
        connectionHealth: 'not-reported',
        registeredToolCount: 1,
        oauth: 'signed-in',
      },
    ],
  })),
  writeClipboard: vi.fn(async () => true),
  // Settings › Plugins' rule: 40 packages, 38 on, however many Loader rows they register.
  bundles: vi.fn(async () => ({ bundles: Array.from({ length: 40 }, (_, index) => ({ enabled: index >= 2 })) })),
}))

vi.mock('@dshfiles/dshx/client', () => ({
  useApi: (contract: { readonly id: string }) =>
    contract.id === 'registry' ? { list: mocks.registryList } : contract.id === 'settings-shell' ? { bundles: mocks.bundles } : { list: mocks.mcpList },
}))
vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({ writeClipboard: mocks.writeClipboard }))
// settings-shell's published count, by its own rule (its dist is built at integration, not in this lane).
vi.mock('@dshfiles/settings-shell/plugin-counts', () => ({
  settingsShellApi: { id: 'settings-shell' },
  pluginCounts: (bundles: readonly { readonly enabled: boolean }[]) => ({ enabled: bundles.filter(bundle => bundle.enabled).length, total: bundles.length }),
}))

const { CapabilitiesHubPanel } = await import('./hub-panel.js')

afterEach(cleanup)

const renderPanel = (hasPanel: (panelId: string) => boolean = () => true) => {
  const openPanel = vi.fn()
  render(
    <PluginQueryProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CapabilitiesHubPanel countParts={async () => ({ total: 120, enabled: 110 })} hasPanel={hasPanel} openPanel={openPanel} />
    </PluginQueryProvider>,
  )
  return { openPanel }
}

describe('CapabilitiesHubPanel', () => {
  it('shows each kind with its count and trust label, and opens its own manager', async () => {
    const { openPanel } = renderPanel()
    const page = screen.getByRole('main', { name: 'Capabilities hub' })
    const skills = within(page).getByRole('region', { name: 'Skills' })
    expect(await within(skills).findByText('2 installed: 1 project, 1 your home')).toBeTruthy()
    expect(within(skills).getByText('Agent instructions')).toBeTruthy()
    const mcp = within(page).getByRole('region', { name: 'MCP servers' })
    expect(await within(mcp).findByText('1 configured, 1 enabled')).toBeTruthy()
    expect(within(mcp).getByText('Tools and credentials')).toBeTruthy()
    const plugins = within(page).getByRole('region', { name: 'DSH plugins' })
    expect(await within(plugins).findByText('38 of 40 plugins are on')).toBeTruthy()
    expect(within(plugins).getByText('Executable code')).toBeTruthy()

    fireEvent.click(within(mcp).getByRole('button', { name: 'Open MCP servers' }))
    fireEvent.click(within(plugins).getByRole('button', { name: 'Open Plugins' }))
    fireEvent.click(within(skills).getByRole('button', { name: 'Open Agent toolkit' }))
    expect(openPanel.mock.calls).toEqual([['mcp-servers'], ['plugins'], ['dshfiles-agent-toolkit']])
  })

  it('draws the three kinds as one list that fills the pane, with neutral chips and no card inside a card', async () => {
    renderPanel()
    const list = document.querySelector('[data-hub-list]')
    expect(list).not.toBeNull()
    // The page fills its pane: no max-width column around the list.
    expect(list?.className).not.toMatch(/max-w-/u)
    for (const name of ['Skills', 'MCP servers', 'DSH plugins']) {
      const row = screen.getByRole('region', { name })
      // A row of the list, not a bordered card of its own.
      expect(row.className).not.toMatch(/dshx:border\b|rounded-lg/u)
      const chip = row.querySelector('[data-slot="badge"]')
      // What a kind grants is said in words; blue, amber and solid red were permanent colour on a healthy install.
      expect(chip?.getAttribute('data-variant')).toBe('muted')
    }
    // The warning sentence stays as text beside the chip.
    expect(screen.getByText(/A DSH plugin runs code on the computer that runs DSH and in this browser/u)).toBeTruthy()
    const skillsSh = document.querySelector('[data-skills-sh]')
    expect(skillsSh?.className).not.toMatch(/bg-muted|rounded-md|dshx:border\b/u)
  })

  it('links out to skills.sh and copies the telemetry-off command without running it', async () => {
    renderPanel()
    const link = screen.getByRole('link', { name: 'Open skills.sh' })
    expect(link.getAttribute('href')).toBe('https://skills.sh')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
    fireEvent.click(screen.getByRole('button', { name: 'Copy install command' }))
    expect(mocks.writeClipboard).toHaveBeenCalledWith(expect.stringMatching(/^DISABLE_TELEMETRY=1 npx skills@\d/u))
    expect(await screen.findByText('Copied')).toBeTruthy()
  })

  it('keeps a missing manager visible with the fix instead of a dead button', () => {
    renderPanel(panelId => panelId !== 'dshfiles-agent-toolkit')
    const skills = screen.getByRole('region', { name: 'Skills' })
    expect(within(skills).getByRole('button', { name: 'Open Agent toolkit' }).hasAttribute('disabled')).toBe(true)
    expect(within(skills).getByText(/Add @dshfiles\/agent-toolkit to the profile and restart DSH/u)).toBeTruthy()
  })

  it('shows no count while a list is still loading, never a 0 from a list that has not arrived (10b)', async () => {
    mocks.registryList.mockImplementationOnce(() => new Promise(() => undefined))
    mocks.mcpList.mockImplementationOnce(() => new Promise(() => undefined))
    renderPanel()
    const skills = await screen.findByRole('region', { name: 'Skills' })
    const servers = screen.getByRole('region', { name: 'MCP servers' })
    expect(within(skills).getByText('Counting…')).toBeTruthy()
    expect(within(servers).getByText('Counting…')).toBeTruthy()
    expect(servers.textContent).not.toContain('0 configured')
    expect(skills.textContent).not.toContain('No skills found')
  })
})
