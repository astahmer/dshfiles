import { lazyView } from '@dshfiles/plugin-ui/components/lazy-view'
import type {} from '@deepseek-ai/dsh-api-gateway/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-api-workspace-files/client'
import type { UseSidebarRightTabInfo } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { Command, defineClient, FileViewer, Files, type FilesService, SessionScreen, SettingsSection, type SettingsSectionItem } from '@dshfiles/dshx/client'
import type { SettingsValue } from '@dshfiles/dshx/settings'
import { createStoredValue } from '@dshfiles/plugin-ui/hooks/stored-value'
import { PluginQueryProvider } from '@dshfiles/plugin-ui/query'
import { panelOccurrenceStorageKey, useWorkbenchScopeKey } from '@dshfiles/workbench/panel-occurrence'
import { WORKBENCH_MAIN_PANEL_ID, workbenchPanels, type WorkbenchPanelProps } from '@dshfiles/workbench/registry'
import { threadOnScreen } from '@dshfiles/workbench/thread-on-screen'
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { createEditorStore, type EditorStore } from './editor-store.js'
import { EditorOpenFileLinksSetting } from './editor-open-file-links-setting.js'
import { editorSettingsLocale, EDITOR_SETTINGS_LOCALE_NAMESPACE } from './editor-settings-locales.js'
import { EDITOR_OPEN_FILE_LINKS_OWNER_ID } from './editor-settings-row.js'
import {
  EDITOR_FILES_PANE_ID,
  OpenFileAddress,
  fileLinkParamsSchema,
  GO_TO_LINE_EVENT,
  goToLineRequestSchema,
  OPEN_FILE_EVENT,
  openFileRequestSchema,
} from './open-file.js'
import { openFileLinksPreference } from './open-file-links-preference.js'
import { EDITOR_SETTINGS_NAMESPACE } from './settings-namespace.js'
import { editorSettings } from './settings.js'
import { createFollowedSession } from './followed-session.js'
import { createPageThreads, type PageThread } from './page-thread.js'
import { createRecentThreads, RecentThreads, type SessionListSource } from './recent-threads.js'
import { MarkdownPreview } from './markdown-preview.js'
import { createSessionScreen } from './session-screen.js'
import { createWorkspaceFileIndex } from './workspace-files.js'

/** The editor and Artifacts pages load when one first opens, not at page boot. */
const views = () => import('./lazy-views.js')
const ArtifactsPanel = lazyView(() => views().then(module => module.LazyViews.ArtifactsPanel), { label: 'Artifacts' })
const EditorPanel = lazyView(() => views().then(module => module.LazyViews.EditorPanel), { label: 'Editor' })

const RIGHT_PANE_KIND = 'dshfiles-editor-files'
const WORKBENCH_PANEL_ID = 'dshfiles-editor.main'
const FILE_LINK_ID = '@dshfiles/editor/file-link'
const FILE_LINK_KIND = 'dshfiles-editor-file-link'
const MONACO_STYLE_SELECTOR = 'style[data-dshfiles-monaco]'

// Open requests arrive while no editor surface is mounted, so the settings are mirrored where the event handler reads them.
const placement = createStoredValue({
  key: 'dshfiles-editor:placement',
  schema: Schema.Literals(['workbench', 'right-panel']),
  fallback: 'workbench',
})
// Monaco stays in this one chunk (dshx forbids others); the dynamic import only defers evaluating it until a file opens.
const loadEngine = () => import('./monaco-engine.js').then(module => module.monacoEngine)

const noSession = (): undefined => undefined

const sessionListSchema = Schema.Struct({ byId: Schema.Record(Schema.String, Schema.Unknown) })
const sessionCwdSchema = Schema.Struct({ cwd: Schema.String.check(Schema.isMinLength(1)) })

/**
 * The Client `sessions` service (`ISessions.list`). This package also types the Host `ctx.sessions` (a different
 * shape under the same name) for its write API, so the Client face is decoded here; the declaration keeps the
 * observable's own reference (and `this`).
 */
const clientSessionsSchema = Schema.Struct({
  list: Schema.declare<SessionListSource>(
    (value): value is SessionListSource =>
      typeof value === 'object' &&
      value !== null &&
      'getSnapshot' in value &&
      typeof value.getSnapshot === 'function' &&
      'subscribe' in value &&
      typeof value.subscribe === 'function',
  ),
})
const noSessionList: SessionListSource = { getSnapshot: () => ({}), subscribe: () => () => undefined }

export default defineClient({
  name: '@dshfiles/editor',
  locales: [editorSettingsLocale],
  inject: ['slots', 'sidebarRightTabs', 'sidebarRight', 'sessions', 'uiSession', 'remote', 'remote.workspaceFiles', 'remote.fileReferences', 'configForms'],
  setup(ctx, decorate, metadata) {
    metadata?.plugin?.add(FileViewer, {
      id: 'dshfiles-editor.markdown-preview',
      title: 'Preview',
      matches: path => /\.(?:md|markdown|mdx)$/iu.test(path),
      component: MarkdownPreview,
    })
    // The form's value is the Host's schema-resolved section, so its fields arrive with their defaults applied.
    const settingsForm = ctx.configForms.get<SettingsValue<typeof editorSettings.schema>>(EDITOR_SETTINGS_NAMESPACE)
    const mirrorSettings = (): void => {
      const settings = settingsForm.getSnapshot().value
      if (settings === undefined) return
      placement.set(settings.editorPlacement)
      openFileLinksPreference.set(settings.openFileLinks)
    }
    ctx.effect(() => {
      mirrorSettings()
      void ctx.configForms.describe().ensure()
      return settingsForm.subscribe(mirrorSettings)
    }, 'dshfiles-editor: mirror placement and file-link settings')

    const tSettings = ctx.locale.bind(EDITOR_SETTINGS_LOCALE_NAMESPACE)
    const OpenFileLinksRow = (): JSX.Element => <EditorOpenFileLinksSetting t={tSettings} />
    const plugin = metadata?.plugin
    if (plugin !== undefined)
      plugin.add(SettingsSection, (track): SettingsSectionItem => {
        track(plugin.environment.locale)
        return { id: EDITOR_OPEN_FILE_LINKS_OWNER_ID, title: tSettings('openFileLinksTitle'), order: 18, placement: 'general', component: OpenFileLinksRow }
      })

    const clientSessions = Schema.decodeUnknownOption(clientSessionsSchema)(ctx.sessions)
    const store = createEditorStore({
      remote: ctx.remote,
      workspaceRoot: sessionId => {
        if (Option.isNone(clientSessions)) return undefined
        const list = Schema.decodeUnknownOption(sessionListSchema)(clientSessions.value.list.getSnapshot())
        if (Option.isNone(list)) return undefined
        // One summary at a time: an unrelated session's odd shape must not hide this one's cwd.
        const summary = Schema.decodeUnknownOption(sessionCwdSchema)(list.value.byId[sessionId])
        return Option.isSome(summary) ? summary.value.cwd : undefined
      },
    })
    ctx.effect(
      () => () => {
        store.dispose()
        document.querySelector(MONACO_STYLE_SELECTOR)?.remove()
      },
      'dshfiles-editor: store and Monaco styles',
    )

    // The workbench lives in the main slot where no session is on screen, so both surfaces follow the last one shown.
    const followedSession = createFollowedSession(threadOnScreen({ mounted: ctx.sidebarRight.mounted, sessionDrafts: () => ctx.get('sessionDrafts') }))
    ctx.effect(() => followedSession.start(), 'dshfiles-editor: follow the session on screen')
    const subscribeSession = followedSession.subscribe
    const currentSession = followedSession.get

    // A Files or Artifacts page opened before any thread was on screen shows the most recent thread, and its header
    // picker shows another: "Open a thread to…" with no way to pick one was a dead end while threads existed.
    const sessionList = Option.isSome(clientSessions) ? clientSessions.value.list : noSessionList
    const recentThreads = createRecentThreads(sessionList, currentSession)
    // Each page occurrence owns its header pick (AGENTS.md: repeated panel instances own their presentation state).
    const filesThreads = createPageThreads({ followed: followedSession })
    const artifactsThreads = createPageThreads({ followed: followedSession })
    const usePageThread = (threads: typeof filesThreads, base: string, panelId: string) => {
      const scopeKey = useWorkbenchScopeKey()
      const occurrence = useMemo(
        (): PageThread => threads.occurrence(panelOccurrenceStorageKey({ base, panelId, scopeKey, legacyKeys: [] })),
        [threads, base, panelId, scopeKey],
      )
      const read = useMemo(() => {
        const shown = (): SessionId | undefined => {
          const thread = occurrence.picked() ?? currentSession() ?? recentThreads.mostRecent()
          return thread === undefined ? undefined : SessionId(thread)
        }
        const subscribe = (listener: () => void): (() => void) => {
          const offPick = occurrence.subscribe(listener)
          const offFollowed = subscribeSession(listener)
          const offList = recentThreads.subscribe(listener)
          return () => {
            offPick()
            offFollowed()
            offList()
          }
        }
        return { shown, subscribe }
      }, [occurrence])
      const sessionId = useSyncExternalStore(read.subscribe, read.shown, noSession)
      const listSnapshot = useSyncExternalStore(sessionList.subscribe, sessionList.getSnapshot, sessionList.getSnapshot)
      const choice = useMemo(
        () => ({ threads: RecentThreads.options(RecentThreads.decodeRows(listSnapshot), sessionId), select: occurrence.select }),
        [listSnapshot, sessionId, occurrence],
      )
      return { sessionId, choice }
    }

    const SessionEditorPanel = (): JSX.Element => {
      const sessionId = useSyncExternalStore(subscribeSession, currentSession, noSession)
      return <EditorPanel loadEngine={loadEngine} remote={ctx.remote} sessionId={sessionId} store={store} />
    }
    const Panel = decorate(() => (
      <PluginQueryProvider>
        <SessionEditorPanel />
      </PluginQueryProvider>
    ))
    // The Workbench tab is a page: a Files header with the thread picker.
    const FilesPage = decorate((props: WorkbenchPanelProps) => {
      const { sessionId, choice } = usePageThread(filesThreads, 'dshfiles-editor:files-thread', props.panelId)
      return (
        <PluginQueryProvider>
          <EditorPanel loadEngine={loadEngine} remote={ctx.remote} sessionId={sessionId} store={store} page={choice} />
        </PluginQueryProvider>
      )
    })

    // The workbench keeps moved panels mounted, so the Monaco instance and its view state survive docking changes.
    const workbench = workbenchPanels()
    const Artifacts = decorate((props: WorkbenchPanelProps) => {
      const { sessionId, choice } = usePageThread(artifactsThreads, 'dshfiles-editor:artifacts-thread', props.panelId)
      return (
        <PluginQueryProvider>
          <ArtifactsPanel sessionId={sessionId} loadEngine={loadEngine} choice={choice} />
        </PluginQueryProvider>
      )
    })
    const artifactsPanelId = 'dshfiles-editor.artifacts'
    ctx.effect(
      () => workbench.register({ id: artifactsPanelId, title: 'Artifacts', component: Artifacts, allowMultiple: false }),
      'dshfiles-editor: artifacts workbench panel',
    )
    plugin?.add(Command, {
      id: '@dshfiles/editor.artifacts',
      title: 'Artifacts',
      keywords: ['artifact', 'document'],
      run: () => {
        if (!ctx.slots.entriesOfSlot('main').some(entry => entry.options.key === WORKBENCH_MAIN_PANEL_ID)) return false
        workbench.open(artifactsPanelId)
      },
    })
    ctx.effect(() => workbench.register({ id: WORKBENCH_PANEL_ID, title: 'Files', component: FilesPage }), 'dshfiles-editor: workbench panel')
    // Its panel registry is page-global and may exist without it; the workbench is loaded when its own main panel is.
    const workbenchInstalled = (): boolean => ctx.slots.entriesOfSlot('main').some(entry => entry.options.key === WORKBENCH_MAIN_PANEL_ID)
    const showEditor = (): void => {
      // The opened file belongs to the followed thread, so a Files page shows that thread again, not its last pick.
      filesThreads.release()
      if (placement.get() === 'workbench' && workbenchInstalled()) workbench.open(WORKBENCH_PANEL_ID)
      else ctx.sidebarRight.openTab(RIGHT_PANE_KIND, { revealIfOpened: true })
    }

    ctx.effect(
      () =>
        ctx.sidebarRightTabs.register({
          id: EDITOR_FILES_PANE_ID,
          kind: RIGHT_PANE_KIND,
          keepMounted: true,
          title: () => 'Editor',
          guide: [
            { id: 'editor', order: 45, title: () => 'Editor', description: () => 'Browse workspace files and edit them with Monaco.', icon: EditorGlyph },
          ],
        }),
      'dshfiles-editor: right pane tab type',
    )
    ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({ name: 'sidebar.right.pane.tab', key: EDITOR_FILES_PANE_ID }, Panel))

    // Thread tool-call paths and composer references open `dsh-resource://file/session/…` in the right sidebar. This
    // type outranks the Host text preview (`extension` band) for those addresses, hands the file to the editor and
    // closes itself, so the link lands in the one editor surface instead of a read-only preview tab.
    ctx.effect(
      () =>
        ctx.sidebarRightTabs.register({
          id: FILE_LINK_ID,
          kind: FILE_LINK_KIND,
          patterns: ['dsh-resource://file/**'],
          priority: 'extension',
          canOpen: address => openFileLinksPreference.get() && OpenFileAddress.claims(address),
          title: address => OpenFileAddress.parse(address)?.path.split('/').at(-1) ?? 'File',
        }),
      'dshfiles-editor: claim file links',
    )
    const FileLinkRedirect = (props: { readonly useTabInfo: UseSidebarRightTabInfo }): null => {
      const { tab } = props.useTabInfo()
      const address = tab.navigation.address
      const revision = tab.navigation.revision
      const params = tab.navigation.params
      const actions = tab.actions
      useEffect(() => {
        const parsed = OpenFileAddress.parse(address)
        const decodedLine = params === undefined ? Option.none() : Schema.decodeUnknownOption(fileLinkParamsSchema)(params)
        const line = Option.getOrUndefined(decodedLine)?.line
        if (parsed !== undefined) {
          // SAFETY: the id comes from a Host-built address for this Client's Sessions.
          const sessionId = parsed.sessionId as SessionId
          store.open(sessionId, line === undefined ? { path: parsed.path } : { path: parsed.path, line })
          followedSession.show(sessionId)
          showEditor()
        }
        actions.close()
      }, [address, revision, params, actions])
      return null
    }
    ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({ name: 'sidebar.right.pane.tab', key: FILE_LINK_ID }, FileLinkRedirect))

    const openFile = (request: Parameters<EditorStore['open']>[1]): boolean => {
      const sessionId = currentSession()
      if (sessionId === undefined) return false
      store.open(sessionId, request)
      showEditor()
      return true
    }
    ctx.effect(() => {
      const onOpenFile = (event: Event): void => {
        if (!(event instanceof CustomEvent)) return
        const request = Schema.decodeUnknownOption(openFileRequestSchema)(event.detail)
        if (Option.isSome(request) && openFile(request.value)) event.preventDefault()
      }
      const onGoToLine = (event: Event): void => {
        if (!(event instanceof CustomEvent)) return
        const request = Schema.decodeUnknownOption(goToLineRequestSchema)(event.detail)
        const sessionId = currentSession()
        if (Option.isNone(request) || sessionId === undefined) return
        const state = store.getSnapshot()
        const active = state.documents.find(document => document.id === state.activeBySession[sessionId])
        if (active === undefined) return
        event.preventDefault()
        store.open(sessionId, { path: active.path, line: request.value.line })
        showEditor()
      }
      window.addEventListener(OPEN_FILE_EVENT, onOpenFile)
      window.addEventListener(GO_TO_LINE_EVENT, onGoToLine)
      return () => {
        window.removeEventListener(OPEN_FILE_EVENT, onOpenFile)
        window.removeEventListener(GO_TO_LINE_EVENT, onGoToLine)
      }
    }, 'dshfiles-editor: open-file and go-to-line requests')

    ctx.effect(() => {
      const fileIndex = createWorkspaceFileIndex<SessionId>({
        list: async (sessionId, path, signal) => {
          const result = await ctx.remote.workspaceFiles.list(sessionId, path, signal)
          if (!result.ok) throw result.error
          return result.value
        },
        readText: async (sessionId, path, signal) => {
          const result = await ctx.remote.workspaceFiles.read(sessionId, path, {}, signal)
          if (!result.ok) throw result.error
          return result.value.text
        },
        watch: (sessionId, path, signal) => ctx.remote.workspaceFiles.changes(sessionId, path, signal),
      })
      const watch: FilesService['watch'] = (listener, options = {}) => {
        const sessionId = currentSession()
        if (sessionId === undefined) {
          listener({ status: 'no-session' })
          return () => {}
        }
        const stop = fileIndex.request(sessionId, listener)
        options.signal?.addEventListener('abort', stop, { once: true })
        return stop
      }
      const withdraw =
        metadata?.plugin?.provide(Files, {
          watch,
          open: openFile,
          openIn: async input => {
            const result = await ctx.remote.session.openWorkspacePath(
              input.reveal === true
                ? { path: input.path, action: 'reveal' }
                : input.application === undefined
                  ? { path: input.path }
                  : { path: input.path, application: input.application },
            )
            return result.ok
          },
        }) ?? (() => {})
      const provided = plugin?.provide(
        SessionScreen,
        createSessionScreen({
          current: {
            get: () => ctx.uiSession.adapter.current.getSnapshot().key,
            subscribe: listener => ctx.uiSession.adapter.current.subscribe(listener),
          },
          mounted: { get: currentSession, subscribe: subscribeSession },
          fileIndex,
          asSessionId: SessionId,
          list: (sessionId, path, signal) => ctx.remote.workspaceFiles.list(sessionId, path, signal),
          search: (sessionId, query, signal) => ctx.remote.fileReferences.list(sessionId, query, signal),
        }),
      )
      return () => {
        withdraw()
        provided?.()
        fileIndex.dispose()
      }
    }, 'dshfiles-editor: session screen, workspace files and the Files contract')
  },
})

const EditorGlyph = (props: { readonly size?: number | undefined }): JSX.Element => (
  <svg
    aria-hidden
    fill="none"
    height={props.size ?? 18}
    stroke="currentColor"
    strokeLinecap="round"
    strokeWidth="1.5"
    viewBox="0 0 24 24"
    width={props.size ?? 18}
  >
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
    <path d="M14 3v5h5M10 13l-2 2 2 2M14 13l2 2-2 2" />
  </svg>
)
