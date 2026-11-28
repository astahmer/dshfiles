import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { BrowserBroker, type Live, type Subscribable } from './broker.js'
import { CommandChords } from './command-chords.js'
import { HostCommandsModel } from './host-commands.js'
import { MarkdownLinks } from './links.js'
import { LocaleNamespaceModel } from './locale.js'

const decode = <S extends Schema.ConstraintDecoder<unknown>>(schema: S, input: unknown): S['Type'] | undefined =>
  Option.getOrUndefined(Schema.decodeUnknownOption(schema)(input))

export interface ConfirmInput {
  readonly title: string
  readonly description?: string
  readonly confirm?: string
  readonly cancel?: string
  /** Styles confirm as destructive and starts focus on cancel. */
  readonly danger?: boolean
}

/** A confirm with a second, non-cancelling way out: `confirm`, `alternative`, or cancel. */
export interface DecideInput {
  readonly title: string
  readonly description?: string
  readonly confirm: string
  readonly alternative: string
  readonly cancel?: string
}

export type DecideAnswer = 'confirm' | 'alternative'

export interface AlertInput {
  readonly title: string
  readonly description?: string
}

export interface PromptInput {
  readonly title: string
  readonly description?: string
  readonly placeholder?: string
  readonly initial?: string
  /** Hides what the user types, for a token or a password. */
  readonly secret?: boolean
}

export interface SelectOption<Value extends string> {
  readonly title: string
  readonly description?: string
  readonly value: Value
  readonly group?: string
}

export interface SelectInput<Value extends string> {
  readonly title: string
  readonly options: readonly SelectOption<Value>[]
  readonly current?: Value
}

/** Ask the user in the app's own dialogs. Cancelling resolves false or undefined. */
export interface DialogsService {
  confirm(input: ConfirmInput): Promise<boolean>
  /** Resolves undefined when the user cancels, presses Escape or clicks outside. */
  decide(input: DecideInput): Promise<DecideAnswer | undefined>
  alert(input: AlertInput): Promise<void>
  /** Never resolves an empty string: submitting an empty field does nothing. */
  prompt(input: PromptInput): Promise<string | undefined>
  select<Value extends string>(input: SelectInput<Value>): Promise<Value | undefined>
}

export type ToastTone = 'info' | 'success' | 'warning' | 'danger'

export interface ToastInput {
  readonly title: string
  readonly description?: string
  readonly tone?: ToastTone
  readonly action?: { readonly label: string; readonly run: () => void }
  /** Milliseconds before it closes on its own; 0 keeps it until dismissed. */
  readonly duration?: number
}

export interface ToastsService {
  /** Show one toast; the returned function dismisses it. */
  show(input: ToastInput): () => void
}

/**
 * Where a command's keys apply, as `@dshfiles/shortcuts` matches them.
 *
 * - `global` (the default): anywhere; a modified chord also fires from a text field.
 * - `page` / `not-typing`: anywhere except a text field or an IME composition.
 * - `list`, `triage`, `changes`: only while focus (or, with nothing focused, the last region used) sits inside an
 *   element marked `data-shortcut-scope="<scope>"`, and never while typing.
 * - `composer`: only from inside an element marked `data-shortcut-scope="composer"`; modified chords only.
 *
 * Keys without a primary modifier (`J`, `Shift+J`, `?`, `G I`) never fire while typing, whatever the scope, and the
 * user can turn them off (Settings › Shortcuts › Single-key shortcuts, WCAG 2.1.4).
 */
export type CommandScope = 'global' | 'page' | 'not-typing' | 'list' | 'triage' | 'changes' | 'composer'

/** What triggered a command: the key spec that matched (`3`, `Shift+J`) and its event, absent from the palette. */
export interface CommandTrigger {
  readonly keys?: string
  readonly event?: KeyboardEvent
}

/** A command the command palette lists and its keys run. */
export interface CommandItem {
  /** Unique across plugins; prefix it with the plugin id, e.g. `@dshfiles/backlog.capture`. */
  readonly id: string
  readonly title: string
  readonly description?: string
  readonly keywords?: readonly string[]
  readonly group?: string
  /**
   * Default keys: a chord (`Mod+Shift+K`, `Mod+Alt+Enter`, `Alt+J`), a single key (`J`, `Shift+J`, `?`, `Enter`) or a
   * two-step sequence (`G I`: G, then I within 1.2 s). The owner decides whether it binds.
   */
  readonly keys?: readonly string[]
  /** False takes it out of the palette and turns its keys off. */
  readonly enabled?: boolean
  /** Keeps it out of the palette; its keys still work. */
  readonly hidden?: boolean
  /** Lists it in Settings › Shortcuts so the user can rebind its keys; its id must map to a Host shortcut id (`CommandChords.shortcutId`). */
  readonly editable?: boolean
  /** Where its keys apply; see `CommandScope`. `page` turns them off while a text field has focus. */
  readonly scope?: CommandScope
  /**
   * For a region scope (`list`, `triage`, `changes`, `composer`): the element whose keys these are. Its keys apply only
   * while the matched region is this element or sits inside it, so two mounted lists can both bind `J`. Absent: any
   * region of that scope.
   */
  readonly region?: () => Element | null | undefined
  /** The cheat-sheet group it lists under; its scope's name by default (Global, List, Triage, Changes, Composer). */
  readonly section?: string
  /**
   * Whether its keys still apply while a terminal owns the keyboard.
   *
   * The default, `true`, keeps them on: only the chords the terminal itself reads
   * (`Ctrl+J` is a line feed) need the shell to receive the key instead.
   */
  readonly allowInTerminal?: boolean
  /** Name of a `/` menu entry in the composer that runs it, without the slash. */
  readonly slash?: string
  /** Shown in the palette before anything is typed. */
  readonly suggested?: boolean
  /** From a key press, false declines the key so it reaches its target. */
  run(trigger?: CommandTrigger): void | false | Promise<void>
}

/** Leave `sessionId` out to address the composer the user sees. */
export interface ComposerTarget {
  readonly sessionId?: string
}

/** A chip in the composer: a workspace file, text sent as a quote or a note, or a comment on file lines; an annotation joins the draft's annotation pill instead. */
export type ComposerAttachment =
  | { readonly kind: 'file'; readonly path: string }
  | { readonly kind: 'terminal-excerpt'; readonly text: string; readonly label?: string }
  | { readonly kind: 'quote' | 'note'; readonly text: string; readonly label?: string }
  | { readonly kind: 'comment'; readonly path: string; readonly line: number; readonly endLine?: number; readonly text: string }
  | {
      readonly kind: 'annotation'
      readonly text: string
      /** Opaque locator of the quoted message, handed back when the user asks to see it. */
      readonly source?: string
      /** The comment written with the annotation in one step; empty or absent adds none. */
      readonly comment?: string
    }

/** One annotation on the composer's review layer: a quoted passage and the comment written on it. */
export interface ComposerAnnotation {
  /** Opaque identity; draft annotations and sent history have separate id spaces. */
  readonly id: string
  readonly text: string
  /** The user's comment; empty until one is written. */
  readonly comment: string
  /** Opaque locator of the quoted passage, handed back when the user asks to see it; empty when unknown. */
  readonly source: string
  /** Whether the message carrying it was sent; sent history persists across reloads. */
  readonly sent: boolean
}

export interface ComposerModelSelection {
  readonly provider: string
  readonly model: string
  /** Reasoning effort, e.g. `high`; the model's default when absent. */
  readonly variant?: string
}

/** The conversation composer: its draft, chips and model. Verbs return false when no composer can take them. */
export interface ComposerService {
  /** Session id of the composer on screen; undefined on a screen without one. */
  readonly current: Subscribable<string | undefined>
  /** Whether the composer on screen holds keyboard focus. */
  readonly focused: Subscribable<boolean>
  /** The draft as plain text, chips in their clipboard form. */
  text(target?: ComposerTarget): string | undefined
  /** Replace the whole draft. */
  setText(input: ComposerTarget & { readonly text: string }): boolean
  /** Insert at the caret, or at the end when the composer never had focus. */
  insert(input: ComposerTarget & { readonly text: string }): boolean
  attach(input: ComposerTarget & { readonly attachment: ComposerAttachment }): boolean
  /** The target composer's annotations: sent history first, then the draft's, in the order they were added. */
  annotations(target?: ComposerTarget): Subscribable<readonly ComposerAnnotation[]>
  /** Write, or clear with an empty string, the comment on one annotation, draft or sent. */
  setAnnotationComment(input: ComposerTarget & { readonly id: string; readonly comment: string }): boolean
  /** Remove one annotation, draft or sent. */
  removeAnnotation(input: ComposerTarget & { readonly id: string }): boolean
  /** Choose the model and variant the next message uses. */
  setModel(input: ComposerTarget & { readonly selection: ComposerModelSelection }): Promise<boolean>
  focus(target?: ComposerTarget): boolean
}

export type WorkspaceFilesState =
  | { readonly status: 'no-session' }
  | { readonly status: 'indexing' | 'ready'; readonly sessionId: string; readonly files: readonly string[]; readonly truncated: boolean }

export interface WorkspaceEntry {
  readonly name: string
  /** Workspace-relative. */
  readonly path: string
  readonly type: 'file' | 'directory' | 'other'
}

export interface WorkspaceSearchHit {
  readonly path: string
  readonly kind: 'file' | 'directory'
}

/** Leave `sessionId` out to address the session side panels follow (`mounted`). */
export interface WorkspaceFilesService {
  /** Workspace-relative file paths of the mounted session, walked and kept fresh while someone subscribes. */
  readonly index: Subscribable<WorkspaceFilesState>
  /** One directory of the tree; `''` is the workspace root. Undefined when it cannot be listed. */
  list(input: { readonly path: string; readonly sessionId?: string; readonly signal?: AbortSignal }): Promise<readonly WorkspaceEntry[] | undefined>
  /** The Host's file search, ranked as `@` mentions rank it. */
  search(input: { readonly query: string; readonly sessionId?: string; readonly signal?: AbortSignal }): Promise<readonly WorkspaceSearchHit[]>
}

/** The session screen: which session shows, and its workspace files. */
export interface SessionScreenService {
  /** The session the main view shows; undefined while a panel takes it. */
  readonly current: Subscribable<string | undefined>
  /** The session side panels follow: the last one shown, kept while a panel takes the main view. */
  readonly mounted: Subscribable<string | undefined>
  readonly files: WorkspaceFilesService
}

export const Dialogs = BrowserBroker.defineContract<DialogsService>('dshx.dialogs')
export const Composer = BrowserBroker.defineContract<ComposerService>('dshx.composer')
export const SessionScreen = BrowserBroker.defineContract<SessionScreenService>('dshx.session-screen')
export const Toasts = BrowserBroker.defineContract<ToastsService>('dshx.toasts')
export const Command = BrowserBroker.defineRegistry<CommandItem>('dshx.command')

/** Plain browser dialogs, used only while no plugin provides `Dialogs`. */
const browserDialogs: DialogsService = {
  confirm: async input => window.confirm(input.description === undefined ? input.title : `${input.title}\n\n${input.description}`),
  decide: async input => {
    const body = input.description === undefined ? input.title : `${input.title}\n\n${input.description}`
    if (window.confirm(`${body}\n\nOK: ${input.confirm}`)) return 'confirm'
    return window.confirm(`${body}\n\nOK: ${input.alternative}`) ? 'alternative' : undefined
  },
  alert: async input => window.alert(input.description === undefined ? input.title : `${input.title}\n\n${input.description}`),
  prompt: async input => {
    const answer = window.prompt(input.title, input.initial ?? '')
    return answer === null || answer.trim() === '' ? undefined : answer
  },
  select: async input => {
    const listing = input.options.map((option, index) => `${index + 1}. ${option.title}`).join('\n')
    const answer = window.prompt(`${input.title}\n\n${listing}`, '')
    const index = answer === null ? Number.NaN : Number.parseInt(answer, 10) - 1
    return input.options[index]?.value
  },
}

const consoleToasts: ToastsService = {
  show: input => {
    console.info(`dshx toast: ${input.title}${input.description === undefined ? '' : ` — ${input.description}`}`)
    return () => {}
  },
}

const activeOr = <T>(source: Subscribable<Live<T>>, fallback: T): T => {
  const live = source.get()
  return live.status === 'active' ? live.value : fallback
}

const dialogs: DialogsService = {
  confirm: input => activeOr(BrowserBroker.live(Dialogs), browserDialogs).confirm(input),
  decide: input => {
    const provider = activeOr(BrowserBroker.live(Dialogs), browserDialogs)
    // A provider bundle built before `decide` existed lacks the method; it keeps the plain browser fallback.
    return typeof Reflect.get(provider, 'decide') === 'function' ? provider.decide(input) : browserDialogs.decide(input)
  },
  alert: input => activeOr(BrowserBroker.live(Dialogs), browserDialogs).alert(input),
  prompt: input => activeOr(BrowserBroker.live(Dialogs), browserDialogs).prompt(input),
  select: input => activeOr(BrowserBroker.live(Dialogs), browserDialogs).select(input),
}

const toast: ToastsService = {
  show: input => activeOr(BrowserBroker.live(Toasts), consoleToasts).show(input),
}

export interface CommandsService {
  /**
   * Run a command as picking it in the palette does: a contributed `Command` first, then a Host command.
   * @returns false when no enabled command has the id.
   */
  run(id: string): boolean
  /** Every contributed command, in contribution order. */
  readonly list: Subscribable<readonly CommandItem[]>
  /** The keys each command answers to now: the user's binding for an editable command, else its default `keys`. */
  readonly keys: Subscribable<ReadonlyMap<string, readonly string[]>>
}

/**
 * A native external store whose snapshot shape the Host does not publish.
 * `Snapshot` stays a type parameter so the raw value keeps its identity for
 * caching and is decoded with a schema where it is read.
 */
interface NativeStore<Snapshot> {
  getSnapshot(): Snapshot
  subscribe(listener: () => void): () => void
}

interface NativeShortcutCatalog {
  readonly platform: string
  readonly catalog: NativeStore<unknown>
}

const isNativeShortcutCatalog = (value: unknown): value is NativeShortcutCatalog =>
  typeof value === 'object' &&
  value !== null &&
  'platform' in value &&
  typeof value.platform === 'string' &&
  'catalog' in value &&
  typeof value.catalog === 'object' &&
  value.catalog !== null &&
  'getSnapshot' in value.catalog &&
  typeof value.catalog.getSnapshot === 'function'

const ShortcutCatalog = Schema.Array(Schema.Struct({ id: Schema.String, binding: Schema.Unknown, modified: Schema.Boolean }))

const createCommandKeys = <Shortcuts>(shortcuts: () => Shortcuts): Subscribable<ReadonlyMap<string, readonly string[]>> => {
  const commands = BrowserBroker.items(Command)
  let cached: { readonly commands: unknown; readonly catalog: unknown; readonly keys: ReadonlyMap<string, readonly string[]> } | undefined
  return {
    get: () => {
      const native = shortcuts()
      const list = commands.get()
      const snapshot = isNativeShortcutCatalog(native) ? native.catalog.getSnapshot() : undefined
      if (cached !== undefined && cached.commands === list && cached.catalog === snapshot) return cached.keys
      const userBindings = new Map((decode(ShortcutCatalog, snapshot) ?? []).filter(entry => entry.modified).map(entry => [entry.id, entry.binding]))
      const keys = new Map(
        list.map(command => {
          const shortcutId = command.editable === true ? CommandChords.shortcutId(command.id) : undefined
          if (shortcutId === undefined || !userBindings.has(shortcutId) || !isNativeShortcutCatalog(native)) return [command.id, command.keys ?? []]
          const chord = CommandChords.fromBinding({ binding: userBindings.get(shortcutId), platform: native.platform })
          return [command.id, chord === undefined ? [] : [chord]]
        }),
      )
      cached = { commands: list, catalog: snapshot, keys }
      return keys
    },
    subscribe: listener => {
      const native = shortcuts()
      const offCatalog = isNativeShortcutCatalog(native) ? native.catalog.subscribe(listener) : () => {}
      const offCommands = commands.subscribe(listener)
      return () => {
        offCatalog()
        offCommands()
      }
    },
  }
}

const createCommands = <Shortcuts>(shortcuts: () => Shortcuts): CommandsService => ({
  list: BrowserBroker.items(Command),
  keys: createCommandKeys(shortcuts),
  run: id => {
    const command = BrowserBroker.items(Command)
      .get()
      .find(item => item.id === id)
    if (command !== undefined) {
      if (command.enabled === false) return false
      void Promise.resolve()
        .then(() => command.run())
        .catch(error => console.error(`dshx: command ${id} failed`, error))
      return true
    }
    return HostCommandsModel.run(shortcuts(), id)
  },
})

interface NativeLayout {
  readonly panelInfo: { getSnapshot(): { readonly activePanelId: string | null }; subscribe(listener: () => void): () => void }
  selectPanel(panelId: never): void
  toggleSidebar(): void
}

/** The right side region of the session on screen: its native right pane, or the Workbench dock. */
export interface SideRegionService {
  /** Whether it shows its panel; false while no session is on screen or the Host has no side region. */
  readonly expanded: Subscribable<boolean>
  /** Each returns false when the Host has no side region or no session is on screen. */
  open(): boolean
  hide(): boolean
  toggle(): boolean
}

export interface LayoutService {
  /** The selected main panel id, or null while a conversation shows. */
  readonly panel: Subscribable<string | null>
  /** Show a registered main panel, or the conversation with null. Returns false when this Host has no layout. */
  openPanel(panelId: string | null): boolean
  toggleSidebar(): boolean
  readonly side: SideRegionService
}

interface NativeSideRegion {
  isExpanded(): boolean
  toggleExpanded(): void
  readonly expanded?: { getSnapshot(): boolean; subscribe(listener: () => void): () => void }
}

const isNativeSideRegion = (value: unknown): value is NativeSideRegion =>
  typeof value === 'object' &&
  value !== null &&
  'isExpanded' in value &&
  typeof value.isExpanded === 'function' &&
  'toggleExpanded' in value &&
  typeof value.toggleExpanded === 'function'

// The Host's toggle throws while no session is on screen; that is a refusal here, not an error.
const createSideRegion = <SidebarRight>(sidebarRight: () => SidebarRight): SideRegionService => {
  const toggleWhen = (wanted: (expanded: boolean) => boolean): boolean => {
    const native = sidebarRight()
    if (!isNativeSideRegion(native)) return false
    try {
      if (wanted(native.isExpanded())) native.toggleExpanded()
      return true
    } catch {
      return false
    }
  }
  return {
    expanded: {
      get: () => {
        const native = sidebarRight()
        return isNativeSideRegion(native) && native.isExpanded()
      },
      subscribe: listener => {
        const native = sidebarRight()
        return isNativeSideRegion(native) && native.expanded !== undefined ? native.expanded.subscribe(listener) : () => {}
      },
    },
    open: () => toggleWhen(expanded => !expanded),
    hide: () => toggleWhen(expanded => expanded),
    toggle: () => toggleWhen(() => true),
  }
}

const isNativeLayout = (value: unknown): value is NativeLayout =>
  typeof value === 'object' &&
  value !== null &&
  'selectPanel' in value &&
  typeof value.selectPanel === 'function' &&
  'panelInfo' in value &&
  typeof value.panelInfo === 'object' &&
  value.panelInfo !== null

const createLayout = <Layout, SidebarRight>(input: { readonly layout: () => Layout; readonly sidebarRight: () => SidebarRight }): LayoutService => ({
  side: createSideRegion(input.sidebarRight),
  panel: {
    get: () => {
      const native = input.layout()
      return isNativeLayout(native) ? native.panelInfo.getSnapshot().activePanelId : null
    },
    subscribe: listener => {
      const native = input.layout()
      return isNativeLayout(native) ? native.panelInfo.subscribe(listener) : () => {}
    },
  },
  openPanel: panelId => {
    const native = input.layout()
    if (!isNativeLayout(native)) return false
    // MainPanelId is a branded string; the Host validates the key and throws when it is unregistered.
    native.selectPanel(panelId as never)
    return true
  },
  toggleSidebar: () => {
    const native = input.layout()
    if (!isNativeLayout(native)) return false
    native.toggleSidebar()
    return true
  },
})

export interface SaveFileInput {
  readonly name: string
  readonly content: string | Blob
  /** Media type of string content; `text/plain` by default. */
  readonly type?: string
}

export interface SystemService {
  /** Copy text through the Host clipboard; false when the browser refused. */
  copy(text: string): Promise<boolean>
  /** Download content as a file named `name`; false outside a browser page. */
  save(input: SaveFileInput): boolean
  /** Open an http(s) or mailto URL in a new browser tab; false for any other URL. */
  openExternal(url: string): boolean
  /** Open a custom-scheme link (`jj:main`) through its `LinkHandler`, else as `openExternal`; false when neither can. */
  openLink(href: string): boolean
}

const EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

const PRIMITIVES_MODULE = '@deepseek-ai/dsh-client-ui-primitives'

// The Host's clipboard helper falls back to execCommand where navigator.clipboard is missing (plain-http remote pages).
// The platform module is read through the Client module loader's `require` so the bundler leaves it alone.
const hostClipboard = (text: string): Promise<boolean> | undefined => {
  try {
    const load = typeof require === 'function' ? require : undefined
    const primitives: unknown = load?.(PRIMITIVES_MODULE)
    if (typeof primitives !== 'object' || primitives === null || !('writeClipboard' in primitives) || typeof primitives.writeClipboard !== 'function')
      return undefined
    return Promise.resolve(primitives.writeClipboard(text)).then(written => written === true)
  } catch {
    return undefined
  }
}

// Revoking the object URL right after the click cancels the download in some browsers.
const DOWNLOAD_URL_TTL_MS = 60_000

const system: SystemService = {
  copy: text =>
    hostClipboard(text) ??
    globalThis.navigator?.clipboard?.writeText(text).then(
      () => true,
      () => false,
    ) ??
    Promise.resolve(false),
  save: input => {
    if (typeof document === 'undefined') return false
    const blob = typeof input.content === 'string' ? new Blob([input.content], { type: input.type ?? 'text/plain' }) : input.content
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = input.name
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_URL_TTL_MS)
    return true
  },
  openExternal: url => {
    if (typeof window === 'undefined' || !URL.canParse(url) || !EXTERNAL_PROTOCOLS.has(new URL(url).protocol)) return false
    window.open(url, '_blank', 'noopener,noreferrer')
    return true
  },
  openLink: href => MarkdownLinks.open(href) || system.openExternal(href),
}

export type NotificationPermissionState = 'default' | 'granted' | 'denied' | 'unsupported'

export interface NotifyInput {
  readonly title: string
  readonly body?: string
  /** A later notification with the same tag replaces this one. */
  readonly tag?: string
  /** Runs once the page has focus, when the user clicks the notification. */
  readonly onClick?: () => void
}

export interface NotificationsService {
  /** `unsupported` where the browser has no Notification API. */
  permission(): NotificationPermissionState
  /** Ask the user to allow notifications; browsers only show the prompt from a user gesture. */
  requestPermission(): Promise<NotificationPermissionState>
  /** Show an OS notification without ever prompting; false without permission or when the browser refuses. */
  notify(input: NotifyInput): boolean
}

const BrowserNotificationPermission = Schema.Literals(['default', 'granted', 'denied'])

const browserNotification = (): typeof Notification | undefined => (typeof window !== 'undefined' && 'Notification' in window ? window.Notification : undefined)

const readNotificationPermission = (): NotificationPermissionState => {
  const api = browserNotification()
  return api === undefined ? 'unsupported' : (decode(BrowserNotificationPermission, api.permission) ?? 'unsupported')
}

const notifications: NotificationsService = {
  permission: readNotificationPermission,
  // Older Safari answers through a callback and resolves undefined, so the permission is read again.
  requestPermission: async () => {
    const api = browserNotification()
    if (api === undefined) return 'unsupported'
    try {
      return decode(BrowserNotificationPermission, await api.requestPermission()) ?? readNotificationPermission()
    } catch {
      return readNotificationPermission()
    }
  },
  // Some browsers only allow notifications from a service worker and throw here.
  notify: input => {
    const api = browserNotification()
    if (api?.permission !== 'granted') return false
    try {
      const notification = new api(input.title, {
        ...(input.body !== undefined && { body: input.body }),
        ...(input.tag !== undefined && { tag: input.tag }),
      })
      notification.onclick = () => {
        window.focus()
        input.onClick?.()
        notification.close()
      }
      return true
    } catch {
      return false
    }
  },
}

export type TextDirection = 'ltr' | 'rtl'

export interface LocaleState {
  /** Active UI locale id, e.g. `en` or `zh`. */
  readonly id: string
  readonly direction: TextDirection
}

export interface AppearanceState {
  readonly colorScheme: 'light' | 'dark'
  /** CSS font-family list per role; absent while this Host has no theme service. */
  readonly fonts?: { readonly text: string; readonly code: string; readonly terminal: string }
}

export interface EnvironmentService {
  readonly locale: Subscribable<LocaleState>
  readonly appearance: Subscribable<AppearanceState>
}

type NativeLocale = NativeStore<unknown>

interface NativeTheme<Theme> {
  getTheme(): Theme
}

const isNativeLocale = (value: unknown): value is NativeLocale =>
  typeof value === 'object' &&
  value !== null &&
  'getSnapshot' in value &&
  typeof value.getSnapshot === 'function' &&
  'subscribe' in value &&
  typeof value.subscribe === 'function'

const isNativeTheme = (value: unknown): value is NativeTheme<unknown> =>
  typeof value === 'object' && value !== null && 'getTheme' in value && typeof value.getTheme === 'function'

const LocaleSnapshot = Schema.Struct({ active: Schema.String.check(Schema.isMinLength(1)) })
const ThemeSnapshot = Schema.Struct({
  active: Schema.Struct({ colorScheme: Schema.Literals(['light', 'dark']) }),
  fontFamilies: Schema.Struct({ text: Schema.String, code: Schema.String, terminal: Schema.String }),
})
const TextInfo = Schema.Struct({ direction: Schema.String })

const decodeActiveLocale = (snapshot: unknown): string | undefined => decode(LocaleSnapshot, snapshot)?.active

const decodeAppearance = (snapshot: unknown): AppearanceState | undefined => {
  const theme = decode(ThemeSnapshot, snapshot)
  return theme === undefined ? undefined : { colorScheme: theme.active.colorScheme, fonts: theme.fontFamilies }
}

// Chromium and Firefox ship `getTextInfo()`; older engines and Node expose the `textInfo` getter instead.
const directionOf = (localeId: string): TextDirection => {
  try {
    const locale = new Intl.Locale(localeId)
    const info: unknown =
      'getTextInfo' in locale && typeof locale.getTextInfo === 'function' ? locale.getTextInfo() : 'textInfo' in locale ? locale.textInfo : undefined
    return decode(TextInfo, info)?.direction === 'rtl' ? 'rtl' : 'ltr'
  } catch {
    return 'ltr'
  }
}

const createEnvironment = <Service>(input: {
  readonly service: (name: 'locale' | 'theme') => Service
  readonly on: (event: 'theme/change', listener: () => void) => () => void
}): EnvironmentService => {
  let locale: LocaleState | undefined
  const readLocale = (): LocaleState => {
    const native = input.service('locale')
    const id = (isNativeLocale(native) ? decodeActiveLocale(native.getSnapshot()) : undefined) ?? LocaleNamespaceModel.active()
    if (locale?.id !== id) locale = { id, direction: directionOf(id) }
    return locale
  }
  const fallbackAppearance: AppearanceState = {
    colorScheme: typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
  }
  let appearance: { readonly source: unknown; readonly state: AppearanceState } | undefined
  const readAppearance = (): AppearanceState => {
    const native = input.service('theme')
    if (!isNativeTheme(native)) return fallbackAppearance
    const source = native.getTheme()
    if (appearance !== undefined && appearance.source === source) return appearance.state
    const state = decodeAppearance(source) ?? fallbackAppearance
    appearance = { source, state }
    return state
  }
  return {
    locale: {
      get: readLocale,
      subscribe: listener => {
        const native = input.service('locale')
        return isNativeLocale(native) ? native.subscribe(listener) : () => {}
      },
    },
    appearance: { get: readAppearance, subscribe: listener => input.on('theme/change', listener) },
  }
}

export class AppServicesModel {
  static readonly dialogs = dialogs
  static readonly toast = toast
  static readonly browserDialogs = browserDialogs
  static readonly createCommands = createCommands
  static readonly createLayout = createLayout
  static readonly system = system
  static readonly notifications = notifications
  static readonly createEnvironment = createEnvironment
}
