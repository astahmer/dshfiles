import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { SettingsSectionOwnerProps } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { WorkbenchPanelDefinition, WorkbenchPanelProps, WorkbenchPanelRegistry } from '@dshfiles/workbench/registry'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ShellRenderSlot } from './native/slots.js'
import { useObservable } from './native/use-observable.js'
import type { PluginSettingsPage } from './plugin-settings.js'
import type { GroupedEntries, SettingsOriginFilter } from './settings-groups.js'
import { SettingsTab, type SectionRow, type SettingsViewProps } from './settings-view.js'
import type { FieldTarget } from './shell-machine.js'

export const SETTINGS_WORKBENCH_HUB_ID = 'dshfiles-settings'

interface SettingsWorkbenchHubInput {
  readonly groups: readonly GroupedEntries[]
  readonly activeId: string | undefined
  readonly field: FieldTarget | undefined
  readonly query: string
}

/** A section or field another surface asked Settings to show (`dshfiles:open-settings`, the palette, a section link). */
export interface SettingsOpenRequest {
  readonly sectionId?: string
  readonly field?: FieldTarget
  readonly target?: string
  readonly query?: string
}

interface SettingsHubRegistration {
  readonly visible: () => boolean
  readonly open: (request: SettingsOpenRequest) => void
  /** A phone's Back: the hub forgets its category and shows its list again, as its own Back row does. */
  readonly back: () => void
}

/**
 * One Settings page, several presentations. A request goes to the visible hub; when every hub is hidden, the request
 * waits for the occurrence the shell is about to reveal, so reopening a background Settings tab shows what was asked
 * for instead of the section it happened to hold.
 */
export const createSettingsHubRouter = () => {
  let hubs = new Set<SettingsHubRegistration>()
  let pending: SettingsOpenRequest | undefined
  const deliver = (hub: SettingsHubRegistration): void => {
    if (pending === undefined) return
    hub.open(pending)
    pending = undefined
  }
  return {
    register: (hub: SettingsHubRegistration) => {
      hubs.add(hub)
      return () => {
        hubs.delete(hub)
      }
    },
    /** True when the most recently activated visible hub took it; false leaves it pending for the hub that becomes visible next. */
    open: (request: SettingsOpenRequest): boolean => {
      const hub = [...hubs].find(candidate => candidate.visible())
      if (hub === undefined) {
        pending = request
        return false
      }
      pending = undefined
      hub.open(request)
      return true
    },
    /**
     * A phone top bar's Back (the navigation contract's `back()`): the visible hub returns to its list. False when no
     * hub is visible, so the caller sends Back to the shell's own page instead.
     */
    back: (): boolean => {
      const hub = [...hubs].find(candidate => candidate.visible())
      if (hub === undefined) return false
      hub.back()
      return true
    },
    /** The hub just became the Settings surface: hand it the request that could not be delivered earlier. */
    activate: (hub: SettingsHubRegistration): void => {
      if (!hubs.has(hub)) return
      hubs = new Set([hub, ...hubs])
      deliver(hub)
    },
  }
}

/**
 * The navigation contract's Back (a phone top bar's): a shown docked hub owns its category, so it goes there; with
 * none shown, or none that takes it, the shell's own page forgets its category.
 */
export const settingsBack = (input: {
  readonly hubShown: boolean
  readonly router: Pick<ReturnType<typeof createSettingsHubRouter>, 'back'>
  readonly pageBack: () => void
}): void => {
  if (input.hubShown && input.router.back()) return
  input.pageBack()
}

/** What a shown Settings pane displays: its category, its search and its All / DSH / Plugins filter. */
export interface SettingsHubShown {
  readonly activeId: string | undefined
  readonly query: string
  readonly originFilter: SettingsOriginFilter
}

const NO_COLUMNS: ObservableSnapshot<number> = { getSnapshot: () => 0, subscribe: () => () => undefined }
const NO_ORIGIN_FILTER: ObservableSnapshot<SettingsOriginFilter> = { getSnapshot: () => 'all', subscribe: () => () => undefined }

/**
 * The Settings page as a free-docking pane, with navigation and search owned by this pane rather than the shell actor.
 * Open requests still steer it: without them every caller naming a section landed on General.
 */
export const createSettingsWorkbenchHub = (sources: {
  readonly groups: ObservableSnapshot<readonly GroupedEntries[]>
  readonly router: ReturnType<typeof createSettingsHubRouter>
  readonly initial?: () => SettingsOpenRequest
  readonly view: (input: SettingsWorkbenchHubInput) => Omit<SettingsViewProps, 'onClose'>
  readonly closeSettings: () => void
  /** How many side columns draw the category list now (council round 4 B1): above 0 the pane drops its own. */
  readonly columns?: ObservableSnapshot<number> | undefined
  /** How many phone top bars name the category and carry Back now: above 0 the pane drops its own Back row. */
  readonly phoneBars?: ObservableSnapshot<number> | undefined
  /** The shown pane's category and query, so the column marks and counts what this pane shows; undefined once hidden. */
  readonly report?: ((shown: SettingsHubShown | undefined) => void) | undefined
  /** The shell's source filter, which the side column also sets; absent, the pane keeps its own. */
  readonly originFilter?: { readonly observable: ObservableSnapshot<SettingsOriginFilter>; readonly set: (next: SettingsOriginFilter) => void } | undefined
}): WorkbenchPanelDefinition['component'] =>
  function SettingsWorkbenchHub(props) {
    const groups = useObservable(sources.groups)
    const [initial] = useState(() => sources.initial?.())
    const [activeId, setActiveId] = useState(initial?.sectionId)
    const [field, setField] = useState(initial?.field)
    const [target, setTarget] = useState(initial?.target)
    const [query, setQuery] = useState(initial?.query ?? '')
    // The shell's source filter when it lends one (the side column sets it too), else the pane's own.
    const [ownOriginFilter, setOwnOriginFilter] = useState<SettingsOriginFilter>('all')
    const sharedOriginFilter = useObservable(sources.originFilter?.observable ?? NO_ORIGIN_FILTER)
    const originFilter = sources.originFilter === undefined ? ownOriginFilter : sharedOriginFilter
    const setOriginFilter = sources.originFilter?.set ?? setOwnOriginFilter
    const visible = useRef(props.visible !== false)
    visible.current = props.visible !== false
    const [host, setHost] = useState<HTMLDivElement | null>(null)
    const back = (): void => {
      setActiveId(undefined)
      setField(undefined)
      setTarget(undefined)
    }
    const select = (id: string): void => {
      setActiveId(id)
      setField(undefined)
      setTarget(undefined)
      setQuery('')
    }
    const [hub] = useState<SettingsHubRegistration>(() => ({
      visible: () => visible.current,
      back,
      open: request => {
        if (request.field !== undefined) setActiveId(request.field.sectionId)
        else if (request.sectionId !== undefined) setActiveId(request.sectionId)
        setField(request.field)
        setTarget(request.field === undefined ? request.target : undefined)
        setQuery(previous => request.query ?? (request.field === undefined && request.sectionId === undefined ? previous : ''))
      },
    }))
    useEffect(() => sources.router.register(hub), [hub])
    const shown = props.visible !== false
    useEffect(() => {
      if (shown) sources.router.activate(hub)
    }, [shown, hub])
    const close = props.onClose ?? sources.closeSettings
    const columnNavigation = useObservable(sources.columns ?? NO_COLUMNS) > 0
    const phoneBar = useObservable(sources.phoneBars ?? NO_COLUMNS) > 0
    const report = sources.report
    useEffect(() => {
      if (!shown || report === undefined) return
      report({ activeId, query, originFilter })
      return () => report(undefined)
    }, [shown, activeId, query, originFilter, report])
    const view = sources.view({ groups, activeId, field, query })
    const owner: SettingsSectionOwnerProps & {
      readonly openSection: (sectionId: string) => void
      readonly openSettingsTarget: (target: { readonly entryId: string; readonly fieldPath: readonly string[] }) => boolean
    } = {
      ...view.sectionOwner,
      close,
      openSection: select,
      openSettingsTarget: target => {
        const page = view.pluginPages.find(
          candidate => candidate.ns === target.entryId && candidate.fields.some(field => field.path[0] === target.fieldPath[0]),
        )
        if (page === undefined) return false
        select(page.pageId)
        setField({ sectionId: page.pageId, fieldPath: target.fieldPath })
        return true
      },
    }
    return (
      <div className="dshx-root dshx:h-full dshx:min-h-0 dshx:w-full" data-settings-workbench-hub="" ref={setHost}>
        {host !== null && (
          <SettingsTab
            {...view}
            columnNavigation={columnNavigation}
            host={host}
            phoneBar={phoneBar}
            sectionOwner={owner}
            sectionTarget={target}
            onReveal={entry => {
              select(entry.sectionId)
              setTarget(entry.target)
            }}
            // A docked hub always sits in a pane whose tab closes it (and a phone shows Back above it): a header × would
            // be a second control for the same thing. Sections still get `close` through their owner.
            onClose={undefined}
            onSelect={select}
            // A phone's Back returns this pane to its category list (round five B6).
            onBack={back}
            onSearch={setQuery}
            onOriginFilter={setOriginFilter}
            originFilter={originFilter}
          />
        )}
      </div>
    )
  }

/** The namespace and kind keep a native section distinct from a schema-generated page with the same id. */
export const settingsWorkbenchPanelId = (kind: 'section' | 'page', id: string): string =>
  `dshfiles-settings.${kind}/${Array.from(new TextEncoder().encode(id), byte => byte.toString(16).padStart(2, '0')).join('')}`

interface SettingsWorkbenchSources {
  readonly hub: { readonly title: string; readonly component: WorkbenchPanelDefinition['component'] }
  readonly sections: ObservableSnapshot<readonly SectionRow[]>
  readonly pages: ObservableSnapshot<readonly PluginSettingsPage[]>
  /** Only the sidebar.settings declaring entry may supply this function. Never re-declare its slots. */
  readonly renderSlot: ShellRenderSlot
  readonly renderPage: (page: PluginSettingsPage) => ReactNode
  readonly owner: (close: () => void) => SettingsSectionOwnerProps
  readonly title: (label: string) => string
  readonly closeSettings: () => void
  readonly decorate: (component: WorkbenchPanelDefinition['component']) => WorkbenchPanelDefinition['component']
}

/**
 * Project the existing settings sources into the public panel registry. Component identities survive label/locale
 * refreshes, so an open form is not remounted. Disposal follows the declaring entry, not the workbench's mount.
 */
export const registerSettingsWorkbenchPanels = (registry: Pick<WorkbenchPanelRegistry, 'register'>, sources: SettingsWorkbenchSources): (() => void) => {
  const registrations = new Map<string, { readonly definition: WorkbenchPanelDefinition; readonly dispose: () => void }>()
  const disposeHub = registry.register({
    id: SETTINGS_WORKBENCH_HUB_ID,
    mainPanelId: SETTINGS_WORKBENCH_HUB_ID,
    title: sources.hub.title,
    component: sources.decorate(sources.hub.component),
    allowMultiple: true,
  })

  const componentFor = (kind: 'section' | 'page', sourceId: string): WorkbenchPanelDefinition['component'] =>
    function SettingsWorkbenchPanel(props: WorkbenchPanelProps) {
      const rows = useObservable(sources.sections)
      const pages = useObservable(sources.pages)
      const row = kind === 'section' ? rows.find(candidate => candidate.id === sourceId) : undefined
      const page = kind === 'page' ? pages.find(candidate => candidate.pageId === sourceId) : undefined
      // A removed registration's already-open panel must never fall through to another settings section.
      if (row === undefined && page === undefined) return null
      return (
        <section
          aria-label={sources.title(row?.label || page?.title || sourceId)}
          className="dshx-root dshx:flex dshx:h-full dshx:min-h-0 dshx:flex-col dshx:overflow-y-auto dshx:p-4"
          data-settings-workbench-source={sourceId}
        >
          {page === undefined
            ? sources.renderSlot('settings.section', sources.owner(props.onClose ?? sources.closeSettings), { only: sourceId })
            : sources.renderPage(page)}
        </section>
      )
    }

  const sync = (): void => {
    const desired = new Map<string, { readonly kind: 'section' | 'page'; readonly sourceId: string; readonly title: string }>()
    for (const row of sources.sections.getSnapshot()) {
      if (row.id === '') continue
      desired.set(settingsWorkbenchPanelId('section', row.id), { kind: 'section', sourceId: row.id, title: sources.title(row.label || row.id) })
    }
    for (const page of sources.pages.getSnapshot()) {
      if (page.pageId === '') continue
      desired.set(settingsWorkbenchPanelId('page', page.pageId), { kind: 'page', sourceId: page.pageId, title: sources.title(page.title || page.pageId) })
    }
    for (const [id, current] of registrations) {
      if (desired.has(id)) continue
      current.dispose()
      registrations.delete(id)
    }
    for (const [id, source] of desired) {
      const current = registrations.get(id)
      if (current?.definition.title === source.title) continue
      const definition: WorkbenchPanelDefinition = {
        id,
        title: source.title,
        component: current?.definition.component ?? sources.decorate(componentFor(source.kind, source.sourceId)),
        // Retain saved/programmatic targets without flooding the New tab chooser.
        hiddenFromAdd: true,
      }
      // Register the replacement first: its identity-aware predecessor disposer cannot remove the newer definition.
      const dispose = registry.register(definition)
      current?.dispose()
      registrations.set(id, { definition, dispose })
    }
  }

  const unsubscribe = [sources.sections.subscribe(sync), sources.pages.subscribe(sync)]
  sync()
  return () => {
    disposeHub()
    unsubscribe.forEach(dispose => dispose())
    registrations.forEach(registration => registration.dispose())
    registrations.clear()
  }
}
