import type {} from '@deepseek-ai/dsh-api-gateway/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { DirectoryFlowOwnerProps, DirectoryFlowSlotName } from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import { defineClient, useApi, useSettings } from '@dshfiles/dshx/client'
import { PaletteActions } from '@dshfiles/command-palette/palette-contract'
import { FolderPlusIcon, GitBranchIcon } from '@dshfiles/plugin-ui/icons'
import { PluginQueryProvider, useQuery } from '@dshfiles/plugin-ui/query'
import { createWorkspacePickerPorts, ProjectFolderPicker, type DirectoryPickerPort, type PickerAddAction, type WorkspacePickerPorts } from './picker/index.js'
import { useEffect, useState } from 'react'
import { ProjectAddFlow, type ProjectAddView } from './project-add-flow.js'
import { workspaceFolderBrowserApi } from './directory-browser-api.js'
import { CloneJobsNoticeHost } from './clone-jobs-notice.js'
import { ProjectCloneDialog } from './project-clone-dialog.js'
import { ProjectCreateDialog } from './project-create-dialog.js'
import { ProjectFolderSetup } from './project-folder-setup.js'
import { projectLifecycleApi } from './project-lifecycle-api.js'
import { ProjectAddChooser } from './project-add-chooser.js'
import { ProjectAdoption } from './project-adoption.js'
import { ProjectColorPanel } from './project-color-panel.js'
import { ProjectSettingsPanels } from './project-settings-panels.js'
import { ProjectTone, type ProjectColorChoice } from './project-tone.js'
import { workspaceFolderPickerSettings } from './settings.js'
import { ProjectSettingsSection } from './project-settings-section.js'

const directoryFlowSlotNames: readonly DirectoryFlowSlotName[] = ['sidebar.workspaces.directoryFlow', 'conversation.hero.workspace.directoryFlow']

const directoryFlowLabels = { heading: 'Add a project' } satisfies { readonly heading: string }

type DirectoryFlowView = 'choose' | 'browse' | 'clone' | 'create' | 'inspect'

const DirectoryFlowContent = (
  props: DirectoryFlowOwnerProps &
    WorkspacePickerPorts & {
      readonly initialView?: DirectoryFlowView
      /**
       * Register a folder chosen in the setup step. The native directory-flow hole adopts `onPicked` paths itself and
       * omits this; the flow's own dialog has no such owner and must register before it closes.
       */
      readonly adopt?: (path: string) => Promise<void>
    },
): JSX.Element => {
  const browserApi = useApi(workspaceFolderBrowserApi)
  const lifecycleApi = useApi(projectLifecycleApi)
  const settings = useSettings(workspaceFolderPickerSettings)
  /** The colour chosen in the import dialog outlives it: chips and project labels read the same entry. */
  const picked = (path: string, choice: ProjectColorChoice): void => {
    void settings.set('projectColors', ProjectTone.upsertColor(settings.value?.projectColors ?? [], path, choice)).catch(() => undefined)
    props.onPicked(path)
  }
  /** The setup step's Add: saves the colour, then registers through `adopt` when this flow owns registration. */
  const added = (path: string, choice: ProjectColorChoice): void | Promise<void> => {
    if (props.adopt === undefined) return picked(path, choice)
    void settings.set('projectColors', ProjectTone.upsertColor(settings.value?.projectColors ?? [], path, choice)).catch(() => undefined)
    return props.adopt(path)
  }
  // A surface that asked for New project or Clone (ProjectAddFlow.request) opens the flow on that view; the Host's own
  // add-workspace hole opens on the chooser instead of dropping the operator into a filesystem listing.
  const [view, setView] = useState<DirectoryFlowView>(() => props.initialView ?? 'choose')
  const [returnView, setReturnView] = useState<'choose' | 'browse' | null>(() => (props.initialView === undefined ? 'choose' : null))
  const openSubView = (next: 'create' | 'clone', from: 'choose' | 'browse'): void => {
    setReturnView(from)
    setView(next)
  }
  const closeSubView = (): void => {
    if (returnView === null) props.onCancel()
    else setView(returnView)
  }
  const [candidate, setCandidate] = useState<string | null>(null)
  const tools = useQuery({ queryKey: ['workspace-folder-picker', 'project-tools'], queryFn: () => lifecycleApi.tools({}), retry: false, staleTime: 60_000 })
  const pickerCapabilities = useQuery({
    queryKey: ['workspace-folder-picker', 'capabilities'],
    queryFn: ({ signal }) => browserApi.capabilities({}, { signal }),
    retry: false,
    staleTime: 60_000,
    // The flow mounts again on every opening, and a read that failed on the previous one must not hide Browse… for the
    // rest of the session: it is dropped with the mount instead of being cached.
    gcTime: 0,
  })
  const directoryPicker: DirectoryPickerPort = {
    pick: signal => props.directoryPicker.pick(signal),
    list: (path, signal) => browserApi.list(path === undefined ? {} : { path }, { signal }),
    createDirectory: (path, name) => browserApi.createDirectory({ path, name }),
  }
  if (view === 'choose') {
    return (
      <ProjectAddChooser
        gitHubAvailable={tools.data?.gh === true}
        onBrowse={() => setView('browse')}
        onClone={() => openSubView('clone', 'choose')}
        onClose={props.onCancel}
        onCreate={() => openSubView('create', 'choose')}
        open
      />
    )
  }
  if (view === 'inspect' && candidate !== null) {
    return (
      <ProjectFolderSetup
        api={lifecycleApi}
        path={candidate}
        onAdded={added}
        onClose={() => {
          setCandidate(null)
          setView('browse')
        }}
      />
    )
  }
  if (view === 'clone') {
    return <ProjectCloneDialog api={lifecycleApi} home={tools.data?.home} onClose={closeSubView} onCloned={picked} />
  }
  if (view === 'create') {
    return (
      <ProjectCreateDialog
        api={lifecycleApi}
        defaultParent={settings.value?.projectParent}
        gitHubAvailable={tools.data?.gh === true}
        home={tools.data?.home}
        onClose={closeSubView}
        onCreated={picked}
        onRememberParent={parent => {
          void settings.set('projectParent', parent.trim()).catch(() => undefined)
        }}
      />
    )
  }
  // Creating a project and cloning were hidden behind a "New ▾" button (productivity pass Q5, T5.5): both are direct
  // buttons, and each says whether it creates a project or adds a folder that already exists.
  const addActions: readonly PickerAddAction[] = tools.isSuccess
    ? [
        {
          id: 'create',
          label: 'Create project…',
          icon: <FolderPlusIcon aria-hidden />,
          disabled: props.busy || !tools.data.jj,
          onSelect: () => openSubView('create', 'browse'),
        },
        {
          id: 'clone',
          label: 'Clone repository…',
          icon: <GitBranchIcon aria-hidden />,
          disabled: props.busy || !tools.data.git,
          onSelect: () => openSubView('clone', 'browse'),
        },
      ]
    : []
  return (
    <ProjectFolderPicker
      {...directoryFlowLabels}
      directoryPicker={directoryPicker}
      disabled={props.busy}
      addActions={addActions}
      mode="directories"
      showNativePicker={pickerCapabilities.data?.nativePicker === true}
      pathStyle={pickerCapabilities.data?.pathStyle}
      onClose={props.onCancel}
      onRegisterWorkspace={props.registerWorkspace}
      onUseAbsolutePath={path => {
        setCandidate(path)
        setView('inspect')
      }}
      onSelect={selection =>
        selection.kind === 'workspace'
          ? props.onPicked(selection.canonicalPath)
          : (() => {
              setCandidate(selection.canonicalPath)
              setView('inspect')
            })()
      }
      placeholder="Browse for a project folder…"
      projects={[]}
    />
  )
}

/**
 * The same flow in its own dialog, for surfaces that do not own a native directory-flow hole (the thread list's project
 * picker, ⌘K): ProjectAddFlow.open('browse' | 'create' | 'clone'). Create project and Clone register on the Host
 * (project_create / project_clone), so picking only closes the dialog; Add folder has no native owner to adopt the
 * path, so the setup step registers it through `adopt` before closing.
 */
const ProjectAddFlowHost = (props: WorkspacePickerPorts): JSX.Element | null => {
  const [open, setOpen] = useState(false)
  useEffect(
    () =>
      ProjectAddFlow.handle((view: ProjectAddView) => {
        ProjectAddFlow.request(view)
        setOpen(false)
        // A fresh mount reads the requested view.
        queueMicrotask(() => setOpen(true))
      }),
    [],
  )
  if (!open) return null
  const close = (): void => setOpen(false)
  return (
    <PluginQueryProvider>
      <DirectoryFlowContent
        {...props}
        adopt={path => ProjectAdoption.register(props.registerWorkspace, path).then(close)}
        initialView={ProjectAddFlow.take()}
        open
        busy={false}
        onPicked={close}
        onCancel={close}
        onError={() => undefined}
      />
    </PluginQueryProvider>
  )
}

const DirectoryFlow = (props: DirectoryFlowOwnerProps & WorkspacePickerPorts): JSX.Element | null => {
  if (!props.open) return null
  return (
    <PluginQueryProvider>
      <DirectoryFlowContent {...props} />
    </PluginQueryProvider>
  )
}

export default defineClient({
  name: '@dshfiles/workspace-folder-picker',
  inject: ['slots', 'remote', 'remote.directoryPicker', 'remote.workspace'],
  setup(ctx, decorate, metadata) {
    const ports = createWorkspacePickerPorts(ctx.remote)
    // Users asked agents to create or add projects (productivity pass Q5, T5.5): ⌘K offers both directly.
    const plugin = metadata?.plugin
    // Settings › Projects row for a colour chosen at import: the swatches and custom picker stay reachable afterwards.
    if (plugin !== undefined) plugin.add(ProjectSettingsPanels, { id: 'project-color', order: -10, Panel: plugin.bind(ProjectColorPanel) })
    if (plugin !== undefined)
      for (const row of [
        { id: 'new-project', label: 'Create project…', view: 'create', aliases: ['New project', 'Add project', 'Initialize repository', 'New repository'] },
        {
          id: 'add-folder',
          label: 'Add project…',
          view: 'browse',
          aliases: ['Add folder', 'Add existing folder', 'Add folder as project', 'Open folder', 'Add workspace', 'Register project'],
        },
        { id: 'clone-repository', label: 'Clone repository…', view: 'clone', aliases: ['git clone', 'Clone project'] },
      ] as const)
        plugin.add(PaletteActions, {
          id: `@dshfiles/workspace-folder-picker/${row.id}`,
          group: 'command',
          label: row.label,
          aliases: row.aliases,
          run: () => {
            ProjectAddFlow.open(row.view)
          },
        })
    // A clone outlives the dialog that started it; the shell overlay keeps its phase and retry on screen.
    ctx.slots.inject('shell.overlay', () =>
      ctx.slots.register(
        { name: 'shell.overlay', id: 'dshfiles-workspace-folder-picker-clones', order: 118 },
        decorate(() => (
          <PluginQueryProvider>
            <CloneJobsNoticeHost />
          </PluginQueryProvider>
        )),
      ),
    )
    ctx.slots.inject('shell.overlay', () =>
      ctx.slots.register(
        { name: 'shell.overlay', id: 'dshfiles-workspace-folder-picker-project-add', order: 119 },
        decorate(() => <ProjectAddFlowHost {...ports} />),
      ),
    )
    ctx.slots.inject('settings.section', () =>
      ctx.slots.register(
        {
          name: 'settings.section',
          registrant: '@dshfiles/workspace-folder-picker',
          id: 'dshfiles-workspace-folder-picker-projects',
          order: 34,
          label: () => 'Projects',
        },
        decorate(() => (
          <PluginQueryProvider>
            <ProjectSettingsSection />
          </PluginQueryProvider>
        )),
      ),
    )
    for (const name of directoryFlowSlotNames) {
      ctx.slots.inject(name, () =>
        ctx.slots.register(
          { name, priority: -1000 },
          decorate((props: DirectoryFlowOwnerProps) => <DirectoryFlow {...props} {...ports} />),
        ),
      )
    }
  },
})
