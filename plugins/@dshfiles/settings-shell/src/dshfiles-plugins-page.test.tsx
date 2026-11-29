import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bundleCategoryOf } from './bundle-categories.js'
import { bundleDisplayTitle, DshfilesPluginsView, pluginCounts, settingsEntryIdForBundle } from './dshfiles-plugins-page.js'
import { shellMessages, type ShellTranslate } from './native/locales.js'
import { SettingsGroups } from './settings-groups.js'
import type { PluginBundle, PluginBundleChange } from './shell-api.js'

/** A manifest's display text in English: literal, or the English entry of its translations. */
const resolveText = (value: NonNullable<PluginBundle['title']>): string => (typeof value === 'string' ? value : value.en)

const t: ShellTranslate = (key, values) => (values === undefined ? key : `${key} ${JSON.stringify(values)}`)

const sampleBundles: readonly PluginBundle[] = [
  {
    name: '@dshfiles/main-tabs',
    origin: 'dshfiles',
    title: { en: 'Main tabs' },
    description: null,
    packageDescription: 'Browser-like tabs above the main view.',
    version: '0.1.0',
    enabled: true,
    installed: true,
    availability: 'profile',
    readOnlyReason: null,
    pendingRestart: null,
    rowIds: ['dshfiles-main-tabs'],
    activeRowCount: 1,
  },
  {
    name: '@dshfiles/backlog',
    origin: 'dshfiles',
    title: null,
    description: null,
    packageDescription: 'Project backlog board and triage.',
    version: '0.1.0',
    enabled: false,
    installed: true,
    availability: 'profile',
    readOnlyReason: null,
    pendingRestart: 'disable',
    rowIds: ['dshfiles-backlog'],
    activeRowCount: 0,
  },
  {
    name: '@deepseek-ai/dsh-base',
    origin: 'dsh',
    title: 'DSH Base',
    description: null,
    packageDescription: 'Core DSH runtime.',
    version: '0.2.2-rc.2',
    enabled: true,
    installed: true,
    availability: 'installation',
    readOnlyReason: 'management-required',
    pendingRestart: null,
    rowIds: [],
    activeRowCount: 0,
  },
  {
    name: 'dshmarket',
    origin: 'community',
    title: 'Plugin Market',
    description: null,
    packageDescription: 'Community plugin marketplace.',
    version: '1.66.14',
    enabled: true,
    installed: true,
    availability: 'profile',
    readOnlyReason: null,
    pendingRestart: null,
    rowIds: ['market'],
    activeRowCount: 1,
  },
]

const groups = SettingsGroups.group({
  sections: [{ id: 'market', order: 10, label: 'Plugin Market' }],
  pages: [
    {
      pageId: 'plugin:dshfiles-main-tabs',
      ns: 'dshfiles-main-tabs',
      title: 'Main tabs',
      description: '',
      group: 'plugins',
      origin: 'plugin',
      bundleName: '@dshfiles/main-tabs',
      fields: [],
      modifiedPaths: [],
    },
  ],
  panels: new Set(),
})

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

describe('dshfiles plugins page', () => {
  it('categorizes, titles, and links bundles to their Settings entries', () => {
    expect(bundleCategoryOf({ name: '@dshfiles/main-tabs', origin: 'dshfiles' })).toBe('workspace')
    expect(bundleCategoryOf({ name: '@dshfiles/backlog', origin: 'dshfiles' })).toBe('projects')
    expect(bundleCategoryOf({ name: '@deepseek-ai/dsh-base', origin: 'dsh' })).toBe('core')
    expect(bundleDisplayTitle(sampleBundles[1]!, resolveText)).toBe('Backlog')
    expect(settingsEntryIdForBundle(groups, sampleBundles[0]!)).toBe('plugin:dshfiles-main-tabs')
    expect(settingsEntryIdForBundle(groups, sampleBundles[3]!)).toBe('market')
  })

  it('defaults to dshfiles plugins, filters by status and scope, toggles enablement, and jumps to Settings', async () => {
    const toggled: Array<readonly [string, boolean]> = []
    const opened: string[] = []
    const onToggle = async (name: string, enabled: boolean): Promise<PluginBundleChange> => {
      toggled.push([name, enabled])
      return { name, changed: true, enabled, application: 'applied', restartReason: null, error: null, warnings: [] }
    }
    await act(async () => {
      root.render(
        <DshfilesPluginsView
          bundles={sampleBundles}
          error={undefined}
          groups={groups}
          loading={false}
          onOpenSettings={id => opened.push(id)}
          onRefresh={() => {}}
          onToggle={onToggle}
          refreshing={false}
          resolveLocaleText={resolveText}
          t={t}
        />,
      )
    })

    const shownBundles = () => [...container.querySelectorAll('[data-dshfiles-bundle]')].map(el => el.getAttribute('data-dshfiles-bundle'))
    expect(shownBundles()).toEqual(['@dshfiles/main-tabs', '@dshfiles/backlog'])

    const disabledFilter = container.querySelector<HTMLButtonElement>('[data-plugins-status="disabled"]')
    await act(async () => disabledFilter?.click())
    expect(shownBundles()).toEqual(['@dshfiles/backlog'])

    const allStatus = container.querySelector<HTMLButtonElement>('[data-plugins-status="all"]')
    await act(async () => allStatus?.click())

    const allScope = container.querySelector<HTMLButtonElement>('[data-plugins-scope="all"]')
    await act(async () => allScope?.click())
    expect(shownBundles()).toEqual(['@dshfiles/main-tabs', '@dshfiles/backlog', '@deepseek-ai/dsh-base', 'dshmarket'])

    const search = container.querySelector<HTMLInputElement>('input[aria-label="pluginsPage.searchPlaceholder"]')
    await act(async () => {
      if (search === null) return
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(search, 'backlog')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(shownBundles()).toEqual(['@dshfiles/backlog'])
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="search.clear"]')?.click())
    expect(shownBundles()).toHaveLength(4)

    const mainTabsRow = container.querySelector('[data-dshfiles-bundle="@dshfiles/main-tabs"]')
    const settingsBtn = [...(mainTabsRow?.querySelectorAll('button') ?? [])].find(btn => btn.textContent?.includes('pluginsPage.configure'))
    await act(async () => settingsBtn?.click())
    expect(opened).toEqual(['plugin:dshfiles-main-tabs'])

    const switchBtn = mainTabsRow?.querySelector<HTMLButtonElement>('[role="switch"]')
    await act(async () => switchBtn?.click())
    expect(toggled).toEqual([['@dshfiles/main-tabs', false]])
  })

  it('marks protected, restart-pending and missing bundles and announces a failed toggle', async () => {
    const bundles: readonly PluginBundle[] = sampleBundles.map(bundle =>
      bundle.name === '@dshfiles/backlog' ? { ...bundle, pendingRestart: 'enable', installed: false, availability: 'missing' } : bundle,
    )
    const onToggle = async (name: string, enabled: boolean): Promise<PluginBundleChange> => ({
      name,
      changed: false,
      enabled,
      application: 'failed',
      restartReason: null,
      error: 'profile locked',
      warnings: [],
    })
    await act(async () => {
      root.render(
        <DshfilesPluginsView
          bundles={bundles}
          error={undefined}
          groups={groups}
          loading={false}
          onOpenSettings={() => {}}
          onRefresh={() => {}}
          onToggle={onToggle}
          refreshing={false}
          resolveLocaleText={resolveText}
          t={t}
        />,
      )
    })
    const backlogRow = container.querySelector('[data-dshfiles-bundle="@dshfiles/backlog"]')
    expect(backlogRow?.querySelector('[data-pending-restart="enable"]')?.textContent).toBe('entryCard.startsAfterRestart')
    expect(backlogRow?.textContent).toContain('pluginsPage.notInstalled')
    expect(container.querySelector('[data-plugins-pending-restart]')?.textContent).toBe('pluginsPage.pendingRestart {"count":1}')
    expect(container.querySelector('[data-plugins-category="projects"]')?.getAttribute('aria-label')).toBe('pluginsPage.cat.projects')

    await act(async () => backlogRow?.querySelector<HTMLButtonElement>('[role="switch"]')?.click())
    expect(backlogRow?.querySelector('[role="alert"]')?.textContent).toBe('entryCard.failed {"reason":"profile locked"}')
  })

  it('shows the load error as an alert', async () => {
    await act(async () => {
      root.render(
        <DshfilesPluginsView
          bundles={[]}
          error="Host unreachable"
          groups={groups}
          loading={false}
          onOpenSettings={() => {}}
          onRefresh={() => {}}
          onToggle={async () => {
            throw new Error('unused')
          }}
          refreshing={false}
          resolveLocaleText={resolveText}
          t={t}
        />,
      )
    })
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Host unreachable')
  })
})

/** The English strings, with their placeholders filled. */
const english: ShellTranslate = (key, values) =>
  Object.entries(values ?? {}).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    Object.entries(shellMessages.en).find(([candidate]) => candidate === key)?.[1] ?? key,
  )

describe('Plugins by category copy (DESIGN.md copy rules)', () => {
  it('shows a manifest description only, still finds a plugin by its package description, and says the page in one line', async () => {
    await act(async () => {
      root.render(
        <DshfilesPluginsView
          bundles={sampleBundles}
          error={undefined}
          groups={groups}
          loading={false}
          onOpenSettings={() => {}}
          onRefresh={() => {}}
          onToggle={async name => ({ name, changed: false, enabled: true, application: 'applied', restartReason: null, error: null, warnings: [] })}
          refreshing={false}
          resolveLocaleText={resolveText}
          t={english}
        />,
      )
    })
    // A package.json description is a note between developers: never a row's text (README "Section text").
    const mainTabs = container.querySelector('[data-dshfiles-bundle="@dshfiles/main-tabs"]')
    expect(mainTabs?.textContent).not.toContain('Browser-like tabs')
    const search = container.querySelector<HTMLInputElement>('input[type="text"]')
    await act(async () => {
      if (search === null) return
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(search, 'browser-like')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect([...container.querySelectorAll('[data-dshfiles-bundle]')].map(row => row.getAttribute('data-dshfiles-bundle'))).toEqual(['@dshfiles/main-tabs'])
    expect(english('pluginsPage.subtitle')).toBe('Turn plugins on or off by area. Install and update them in Plugins.')
    expect(english('pluginsPage.openManager')).toBe('Open Plugins')
    expect(english('pluginsPage.launcherSummary')).toBe('The same plugins by area, each with its switch.')
  })
})

describe('one plugin count, plain names (round ten R14)', () => {
  const view = (layout: 'page' | 'section') => (
    <DshfilesPluginsView
      bundles={sampleBundles}
      error={undefined}
      groups={groups}
      layout={layout}
      loading={false}
      onOpenPluginManager={() => {}}
      onOpenSettings={() => {}}
      onRefresh={() => {}}
      onToggle={async name => ({ name, changed: false, enabled: true, application: 'applied', restartReason: null, error: null, warnings: [] })}
      refreshing={false}
      resolveLocaleText={resolveText}
      t={t}
    />
  )

  it('counts every installed plugin once, whichever source the list is narrowed to', async () => {
    expect(pluginCounts(sampleBundles)).toEqual({ enabled: 3, total: 4 })
    await act(async () => root.render(view('section')))
    // The list opens on dshfiles plugins (2), but the count is the same 3 of 4 the hub and Plugins show.
    expect(container.querySelector('[data-plugins-count]')?.textContent).toContain('pluginsPage.countLine {"enabled":3,"total":4}')
    expect(container.querySelector('[data-plugins-scope="all"]')?.textContent).toContain('4')
  })

  it('names rows in words and keeps package ids and versions behind Details', async () => {
    await act(async () => root.render(view('section')))
    const row = container.querySelector('[data-dshfiles-bundle="@dshfiles/main-tabs"]')
    expect(row?.textContent).toContain('Main tabs')
    expect(row?.textContent).not.toContain('@dshfiles/main-tabs')
    expect(row?.textContent).not.toContain('0.1.0')
    expect(row?.querySelector('[data-plugin-details]')?.getAttribute('aria-label')).toBe('pluginsPage.details {"plugin":"Main tabs"}')
  })

  it('draws the stage page on the kit Page template: one h1 with the count line, actions in the header, no summary card', async () => {
    await act(async () => root.render(view('page')))
    const header = container.querySelector('[data-slot="page-header"]')
    expect(header?.querySelector('h1')?.textContent).toBe('pluginsPage.nav')
    expect(header?.textContent).toContain('pluginsPage.countLine')
    expect(container.querySelector('[data-page-action="refresh"]')).not.toBeNull()
    expect(container.querySelector('[data-plugins-summary]')).toBeNull()
  })

  it('keeps Details in one seat beside the switch, with or without a Settings button (round ten 10b)', async () => {
    await act(async () => root.render(view('section')))
    for (const name of ['@dshfiles/main-tabs', '@dshfiles/backlog']) {
      const details = container.querySelector(`[data-dshfiles-bundle="${name}"] [data-plugin-details]`)
      expect(details?.nextElementSibling?.getAttribute('role')).toBe('switch')
    }
  })

  it('shows no count while the bundles load or fail to, never false zeros (round ten)', async () => {
    const render = (loading: boolean, error: string | undefined) => (
      <DshfilesPluginsView
        bundles={[]}
        error={error}
        groups={groups}
        loading={loading}
        onOpenSettings={() => {}}
        onRefresh={() => {}}
        onToggle={async name => ({ name, changed: false, enabled: true, application: 'applied', restartReason: null, error: null, warnings: [] })}
        refreshing={loading}
        resolveLocaleText={resolveText}
        t={t}
      />
    )
    await act(async () => root.render(render(true, undefined)))
    expect(container.querySelector('[data-plugins-count]')?.textContent).toBe('pluginsPage.counting')
    expect(container.querySelector('[data-plugins-count]')?.getAttribute('data-plugins-count')).toBe('loading')
    expect(container.querySelector('[data-plugins-scope="all"]')?.textContent).toBe('pluginsPage.scopeAll')
    expect(container.textContent).not.toMatch(/"total":0/u)
    await act(async () => root.render(render(false, 'Host unreachable')))
    expect(container.querySelector('[data-plugins-count]')?.textContent).toBe('pluginsPage.countUnknown')
    await act(async () => root.render(render(false, undefined)))
    expect(container.querySelector('[data-plugins-count]')?.textContent).toBe('pluginsPage.countLine {"enabled":0,"total":0}')
  })
})

