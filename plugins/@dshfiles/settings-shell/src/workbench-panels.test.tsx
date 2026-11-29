import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SettingsSectionOwnerProps } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { WorkbenchPanelDefinition, WorkbenchPanelRegistry } from '@dshfiles/workbench/registry'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import type { ShellRenderSlot } from './native/slots.js'
import type { PluginSettingsPage } from './plugin-settings.js'
import type { SectionRow } from './settings-view.js'
import { SettingsGroups, type GroupedEntries } from './settings-groups.js'
import {
  createSettingsHubRouter,
  createSettingsWorkbenchHub,
  registerSettingsWorkbenchPanels,
  SETTINGS_WORKBENCH_HUB_ID,
  settingsBack,
  settingsWorkbenchPanelId,
} from './workbench-panels.js'
import type { ShellTranslate } from './native/locales.js'

// The shared Node primitive double omits the native Settings navigation glyphs.
vi.mock('@deepseek-ai/dsh-client-ui-primitives', async importOriginal => ({
  ...(await importOriginal<typeof import('@deepseek-ai/dsh-client-ui-primitives')>()),
  IconSettingsOutlineMedium: () => <svg aria-hidden />,
}))

const page: PluginSettingsPage = { pageId: 'plugin:example', ns: 'example', title: 'Example', description: '', group: 'plugins', fields: [], modifiedPaths: [] }

/** Real identity-aware registry contract, bounded to the bridge's one dependency. */
const registryFixture = () => {
  const definitions = new Map<string, WorkbenchPanelDefinition>()
  const register = vi.fn<WorkbenchPanelRegistry['register']>(definition => {
    definitions.set(definition.id, definition)
    return () => {
      if (definitions.get(definition.id) === definition) definitions.delete(definition.id)
    }
  })
  return { register, definitions }
}

const fixture = () => {
  const registry = registryFixture()
  const sections = createSnapshotStore<readonly SectionRow[]>([{ id: 'general', label: 'General', order: 0 }])
  const pages = createSnapshotStore<readonly PluginSettingsPage[]>([page])
  const renderSlot: ShellRenderSlot = () => <span>Authorized section</span>
  const closeSettings = vi.fn()
  const dispose = registerSettingsWorkbenchPanels(registry, {
    hub: { title: 'Settings', component: () => <span>Settings navigator</span> },
    sections,
    pages,
    renderSlot,
    renderPage: current => <span>{current.description || current.title}</span>,
    owner: close => ({ close }),
    title: label => `Settings: ${label}`,
    closeSettings,
    decorate: component => component,
  })
  return { ...registry, sections, pages, dispose, closeSettings }
}

const definition = (definitions: ReadonlyMap<string, WorkbenchPanelDefinition>, kind: 'section' | 'page', id: string): WorkbenchPanelDefinition => {
  const value = definitions.get(settingsWorkbenchPanelId(kind, id))
  if (value === undefined) throw new Error(`Missing ${kind} ${id}`)
  return value
}

describe('Settings workbench sources', () => {
  it('routes to one visible hub and stops after disposal', () => {
    const router = createSettingsHubRouter()
    const hidden = vi.fn()
    const visible = vi.fn()
    const second = vi.fn()
    const stopHidden = router.register({ visible: () => false, open: hidden, back: vi.fn() })
    const stopVisible = router.register({ visible: () => true, open: visible, back: vi.fn() })
    const stopSecond = router.register({ visible: () => true, open: second, back: vi.fn() })
    expect(router.open({ sectionId: 'models', query: 'test' })).toBe(true)
    expect(hidden).not.toHaveBeenCalled()
    expect(visible).toHaveBeenCalledWith({ sectionId: 'models', query: 'test' })
    expect(second).not.toHaveBeenCalled()
    stopVisible()
    expect(router.open({ sectionId: 'general' })).toBe(true)
    expect(second).toHaveBeenCalledOnce()
    stopSecond()
    stopHidden()
    expect(router.open({})).toBe(false)
  })

  it('prefers the most recently activated visible hub', () => {
    const router = createSettingsHubRouter()
    const first = { visible: () => true, open: vi.fn(), back: vi.fn() }
    const second = { visible: () => true, open: vi.fn(), back: vi.fn() }
    router.register(first)
    router.register(second)
    router.activate(second)
    expect(router.open({ sectionId: 'models' })).toBe(true)
    expect(second.open).toHaveBeenCalledWith({ sectionId: 'models' })
    expect(first.open).not.toHaveBeenCalled()
    router.activate(first)
    router.open({ sectionId: 'general' })
    expect(first.open).toHaveBeenCalledWith({ sectionId: 'general' })
  })

  it('keeps navigation inside each hub and renders the original section and plugin-page controls', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const groups = createSnapshotStore<readonly GroupedEntries[]>(
      SettingsGroups.group({ sections: [{ id: 'general', label: 'General', order: 0 }], pages: [page], panels: new Set() }),
    )
    const modalNavigation = vi.fn()
    const close = vi.fn()
    const fields: unknown[] = []
    const t: ShellTranslate = key => key
    const router = createSettingsHubRouter()
    const Hub = createSettingsWorkbenchHub({
      groups,
      router,
      closeSettings: close,
      view: input => {
        fields.push(input.field)
        return {
          ...input,
          rows: [],
          pluginPages: SettingsGroups.searchablePages(input.groups),
          shortcuts: [],
          openPanel: vi.fn(),
          sectionEntries: [],
          sectionTarget: undefined,
          onReveal: vi.fn(),
          renderSlot: name => {
            if (name !== 'settings.section') return null
            return <input aria-label="Original General control" defaultValue="original value" />
          },
          renderPluginPage: current => <input aria-label="Original plugin control" defaultValue={current.title} />,
          renderMatches: () => null,
          sectionOwner: { close: modalNavigation },
          t,
          onSelect: modalNavigation,
          onSearch: modalNavigation,
        }
      },
    })
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () =>
        root.render(
          <>
            <Hub panelId="settings-one" />
            <Hub panelId="settings-two" />
          </>,
        ),
      )
      const hubs = host.querySelectorAll('[data-settings-workbench-hub]')
      const first = hubs.item(0)
      const second = hubs.item(1)
      expect(first.querySelector('input[aria-label="Original General control"]')).not.toBeNull()
      const example = first.querySelector<HTMLButtonElement>('button[data-nav-id="plugin:example"]')
      await act(async () => example?.click())
      expect(first.querySelector<HTMLInputElement>('input[aria-label="Original plugin control"]')?.value).toBe('Example')
      expect(second.querySelector('input[aria-label="Original General control"]')).not.toBeNull()
      const general = first.querySelector<HTMLButtonElement>('button[data-nav-id="general"]')
      await act(async () => general?.click())
      expect(first.querySelector('input[aria-label="Original General control"]')).not.toBeNull()
      expect(modalNavigation).not.toHaveBeenCalled()
      expect(host.querySelector('[role="dialog"]')).toBeNull()
      expect(host.querySelectorAll('[data-settings-view="tab"]')).toHaveLength(2)
      // The pane's own tab closes a docked hub: its header draws no second close button.
      expect(host.querySelectorAll('[data-settings-close]')).toHaveLength(0)
      expect(fields.every(field => field === undefined)).toBe(true)

      await act(async () => {
        router.open({ sectionId: 'plugin:example' })
      })
      expect(second.querySelector('input[aria-label="Original plugin control"]')).not.toBeNull()
      expect(first.querySelector('input[aria-label="Original General control"]')).not.toBeNull()
    } finally {
      await act(async () => root.unmount())
      host.remove()
      vi.unstubAllGlobals()
    }
  })

  it('delivers a request to the hub that becomes visible after it was asked', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const groups = createSnapshotStore<readonly GroupedEntries[]>(
      SettingsGroups.group({ sections: [{ id: 'general', label: 'General', order: 0 }], pages: [page], panels: new Set() }),
    )
    const router = createSettingsHubRouter()
    const Hub = createSettingsWorkbenchHub({
      groups,
      router,
      closeSettings: vi.fn(),
      view: input => ({
        ...input,
        rows: [],
        pluginPages: SettingsGroups.searchablePages(input.groups),
        shortcuts: [],
        openPanel: vi.fn(),
        sectionEntries: [],
        sectionTarget: undefined,
        onReveal: vi.fn(),
        renderSlot: () => <input aria-label="Original General control" defaultValue="original value" />,
        renderPluginPage: current => <input aria-label="Original plugin control" defaultValue={current.title} />,
        renderMatches: () => null,
        sectionOwner: { close: vi.fn() },
        t: key => key,
        onSelect: vi.fn(),
        onSearch: vi.fn(),
      }),
    })
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const hub = (visible: boolean) => <Hub panelId="settings-hidden" visible={visible} />
    try {
      await act(async () => root.render(hub(false)))
      await act(async () => expect(router.open({ sectionId: 'plugin:example' })).toBe(false))
      expect(host.querySelector('input[aria-label="Original General control"]')).not.toBeNull()
      await act(async () => root.render(hub(true)))
      expect(host.querySelector('input[aria-label="Original plugin control"]')).not.toBeNull()
    } finally {
      await act(async () => root.unmount())
      host.remove()
      vi.unstubAllGlobals()
    }
  })

  it('drops its own list while a side column draws it, and reports what it shows to that column (council round 4 B1)', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const groups = createSnapshotStore<readonly GroupedEntries[]>(
      SettingsGroups.group({ sections: [{ id: 'general', label: 'General', order: 0 }], pages: [page], panels: new Set() }),
    )
    const columns = createSnapshotStore(0)
    const report = vi.fn()
    const router = createSettingsHubRouter()
    const Hub = createSettingsWorkbenchHub({
      groups,
      router,
      closeSettings: vi.fn(),
      columns,
      report,
      view: input => ({
        ...input,
        rows: [],
        pluginPages: SettingsGroups.searchablePages(input.groups),
        shortcuts: [],
        openPanel: vi.fn(),
        sectionEntries: [],
        sectionTarget: undefined,
        onReveal: vi.fn(),
        renderSlot: () => null,
        renderPluginPage: () => null,
        renderMatches: () => null,
        sectionOwner: { close: vi.fn() },
        t: key => key,
        onSelect: vi.fn(),
        onSearch: vi.fn(),
      }),
    })
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => root.render(<Hub panelId="settings-one" />))
      expect(host.querySelector('[data-nav-id="general"]')).not.toBeNull()
      expect(report).toHaveBeenLastCalledWith({ activeId: undefined, query: '', originFilter: 'all' })
      await act(async () => columns.set(1))
      expect(host.querySelector('[data-nav-id="general"]')).toBeNull()
      await act(async () => {
        router.open({ sectionId: 'plugin:example' })
      })
      expect(report).toHaveBeenLastCalledWith({ activeId: 'plugin:example', query: '', originFilter: 'all' })
      // Without a shell filter the pane keeps its own; the column lists the categories it keeps.
      await act(async () => columns.set(0))
      await act(async () => host.querySelector<HTMLButtonElement>('[data-settings-origin-filter] [data-origin-option="dsh"]')?.click())
      expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ originFilter: 'dsh' }))
      await act(async () => root.render(<Hub panelId="settings-one" visible={false} />))
      expect(report).toHaveBeenLastCalledWith(undefined)
    } finally {
      await act(async () => root.unmount())
      host.remove()
      vi.unstubAllGlobals()
    }
  })

  it('sends a phone Back to the visible hub only, and says when none took it (round ten R4)', () => {
    const router = createSettingsHubRouter()
    const hidden = { visible: () => false, open: vi.fn(), back: vi.fn() }
    const shown = { visible: () => true, open: vi.fn(), back: vi.fn() }
    router.register(hidden)
    const stop = router.register(shown)
    expect(router.back()).toBe(true)
    expect(shown.back).toHaveBeenCalledOnce()
    expect(hidden.back).not.toHaveBeenCalled()
    stop()
    expect(router.back()).toBe(false)
  })

  it('routes the navigation contract Back to a shown hub, and to the page when no hub is shown or none takes it', () => {
    const pageBack = vi.fn()
    const taken = { back: vi.fn(() => true) }
    settingsBack({ hubShown: true, router: taken, pageBack })
    expect(taken.back).toHaveBeenCalledOnce()
    expect(pageBack).not.toHaveBeenCalled()
    settingsBack({ hubShown: false, router: taken, pageBack })
    expect(taken.back).toHaveBeenCalledOnce()
    expect(pageBack).toHaveBeenCalledOnce()
    settingsBack({ hubShown: true, router: { back: () => false }, pageBack })
    expect(pageBack).toHaveBeenCalledTimes(2)
  })

  it('drops its own Back row while a phone bar is attached, and the bar Back returns it to its list (round ten R4)', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const groups = createSnapshotStore<readonly GroupedEntries[]>(
      SettingsGroups.group({ sections: [{ id: 'general', label: 'General', order: 0 }], pages: [page], panels: new Set() }),
    )
    const phoneBars = createSnapshotStore(0)
    const report = vi.fn()
    const router = createSettingsHubRouter()
    const Hub = createSettingsWorkbenchHub({
      groups,
      router,
      closeSettings: vi.fn(),
      phoneBars,
      report,
      initial: () => ({ sectionId: 'plugin:example' }),
      view: input => ({
        ...input,
        rows: [],
        pluginPages: SettingsGroups.searchablePages(input.groups),
        shortcuts: [],
        openPanel: vi.fn(),
        sectionEntries: [],
        sectionTarget: undefined,
        onReveal: vi.fn(),
        renderSlot: () => null,
        renderPluginPage: () => null,
        renderMatches: () => null,
        sectionOwner: { close: vi.fn() },
        t: key => key,
        onSelect: vi.fn(),
        onSearch: vi.fn(),
      }),
    })
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => root.render(<Hub panelId="settings-phone" />))
      expect(host.querySelector('[data-settings-back-row]')).not.toBeNull()
      await act(async () => phoneBars.set(1))
      // One header: the phone bar names the category, the pane draws no second "‹ Settings · Example".
      expect(host.querySelector('[data-settings-back-row]')).toBeNull()
      expect(host.querySelector('[data-settings-entry="plugin:example"]')).not.toBeNull()
      await act(async () => {
        expect(router.back()).toBe(true)
      })
      expect(report).toHaveBeenLastCalledWith({ activeId: undefined, query: '', originFilter: 'all' })
      expect(host.querySelector('[data-settings-root]')).not.toBeNull()
    } finally {
      await act(async () => root.unmount())
      host.remove()
      vi.unstubAllGlobals()
    }
  })

  it('offers one Settings hub and keeps individual sections/pages registered but hidden from the chooser', () => {
    const state = fixture()
    try {
      const panels = [...state.definitions.values()]
      expect(panels.map(value => value.title)).toEqual(['Settings', 'Settings: General', 'Settings: Example'])
      expect(panels.filter(value => !value.hiddenFromAdd).map(value => value.id)).toEqual([SETTINGS_WORKBENCH_HUB_ID])
      expect(state.definitions.get(SETTINGS_WORKBENCH_HUB_ID)?.mainPanelId).toBe(SETTINGS_WORKBENCH_HUB_ID)
      expect(panels.filter(value => value.hiddenFromAdd).every(value => value.mainPanelId === undefined)).toBe(true)
      state.sections.set([
        { id: 'general', label: 'General', order: 0 },
        { id: 'general', label: 'Winner', order: 1 },
      ])
      expect(state.definitions.size).toBe(3)
    } finally {
      state.dispose()
    }
    expect(state.definitions.size).toBe(0)
  })

  it('keeps a component mounted through label changes and removes disappeared sources and subscriptions', () => {
    const state = fixture()
    const initial = definition(state.definitions, 'section', 'general')
    state.sections.set([{ id: 'general', label: 'Général', order: 0 }])
    const translated = definition(state.definitions, 'section', 'general')
    expect(translated.title).toBe('Settings: Général')
    expect(translated.component).toBe(initial.component)
    expect(state.register).toHaveBeenCalledTimes(4)
    state.pages.set([])
    expect(state.definitions.size).toBe(2)
    state.dispose()
    state.sections.set([{ id: 'later', label: 'Later', order: 0 }])
    expect(state.definitions.size).toBe(0)
    expect(state.register).toHaveBeenCalledTimes(4)
  })

  it('encodes arbitrary source ids collision-free and keeps section and page identities distinct', () => {
    const inputs = ['models', 'plugin:models', 'plugin/models', '_3A', ':', '语言', 'a b', '%', "!()'*"]
    const ids = inputs.flatMap(id => [settingsWorkbenchPanelId('section', id), settingsWorkbenchPanelId('page', id)])
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id).toMatch(/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/u)
    expect(settingsWorkbenchPanelId('section', 'general')).toBe('dshfiles-settings.section/67656e6572616c')
  })

  it('calls the declaring renderer with only the requested section and closes that panel occurrence', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const sections = createSnapshotStore<readonly SectionRow[]>([{ id: 'general', label: 'General', order: 0 }])
    const pages = createSnapshotStore<readonly PluginSettingsPage[]>([])
    const registry = registryFixture()
    const calls: unknown[][] = []
    let owner: SettingsSectionOwnerProps | undefined
    const renderSlot: ShellRenderSlot = (...args) => {
      calls.push(args)
      return <span>Original General controls</span>
    }
    const closePanel = vi.fn()
    const closeSettings = vi.fn()
    const dispose = registerSettingsWorkbenchPanels(registry, {
      hub: { title: 'Settings', component: () => null },
      sections,
      pages,
      renderSlot,
      renderPage: () => null,
      owner: close => {
        owner = { close }
        return owner
      },
      title: label => `Settings: ${label}`,
      closeSettings,
      decorate: component => component,
    })
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      const panel = definition(registry.definitions, 'section', 'general')
      const Panel = panel.component
      await act(async () => root.render(<Panel onClose={closePanel} panelId={panel.id} />))
      expect(host.textContent).toBe('Original General controls')
      expect(calls).toEqual([['settings.section', owner, { only: 'general' }]])
      owner?.close()
      expect(closePanel).toHaveBeenCalledOnce()
      expect(closeSettings).not.toHaveBeenCalled()
      // Source removal cannot silently render another settings section into the saved panel.
      await act(async () => sections.set([]))
      expect(host.textContent).toBe('')
      expect(calls).toHaveLength(1)
    } finally {
      await act(async () => root.unmount())
      dispose()
      host.remove()
      vi.unstubAllGlobals()
    }
  })

  it('reads updated plugin page content without remounting its registered component', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const state = fixture()
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      const original = definition(state.definitions, 'page', page.pageId)
      const Panel = original.component
      await act(async () => root.render(<Panel panelId={original.id} />))
      expect(host.textContent).toBe('Example')
      await act(async () => state.pages.set([{ ...page, title: 'Exemple', description: 'Updated controls' }]))
      expect(host.textContent).toBe('Updated controls')
      expect(definition(state.definitions, 'page', page.pageId).component).toBe(Panel)
    } finally {
      await act(async () => root.unmount())
      state.dispose()
      host.remove()
      vi.unstubAllGlobals()
    }
  })
})
