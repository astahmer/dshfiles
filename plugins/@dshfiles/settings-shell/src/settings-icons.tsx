/**
 * One glyph per Settings category (round five B5, B6): the desktop column draws it at 16px beside each row, the phone
 * root list as a 28px identity tile. Published as the `@dshfiles/settings-shell/settings-icons` dshx module, so the
 * thread sidebar's Settings column draws the same glyph the page does without restating the table.
 *
 * Council round 6 B3, B4: every item has its own glyph (Models and Model picker, MCP servers and MCP endpoint no longer
 * share one), and both the column glyph and the phone tile take their group's tone, one tone per group.
 */
import {
  AppWindowIcon,
  ArchiveIcon,
  BellIcon,
  BlocksIcon,
  BookOpenIcon,
  BotIcon,
  BrainIcon,
  ChevronsUpDownIcon,
  CircleArrowUpIcon,
  CircleDashedIcon,
  CodeIcon,
  CompassIcon,
  CpuIcon,
  EraserIcon,
  FileTextIcon,
  FileUpIcon,
  FolderGit2Icon,
  FolderIcon,
  GitPullRequestIcon,
  GlobeIcon,
  HistoryIcon,
  IdCardIcon,
  InfoIcon,
  KeyboardIcon,
  KeyRoundIcon,
  LanguagesIcon,
  LayersIcon,
  LayoutGridIcon,
  ListChecksIcon,
  ListIcon,
  ListTodoIcon,
  MessageSquarePlusIcon,
  MessageSquareTextIcon,
  MousePointerClickIcon,
  NetworkIcon,
  PackageIcon,
  PaletteIcon,
  PanelBottomIcon,
  PanelsTopLeftIcon,
  PlugIcon,
  PuzzleIcon,
  RadioTowerIcon,
  RefreshCwIcon,
  RepeatIcon,
  ScanTextIcon,
  ScrollTextIcon,
  ServerIcon,
  ShapesIcon,
  Share2Icon,
  ShieldCheckIcon,
  ShieldIcon,
  SlidersHorizontalIcon,
  SquarePenIcon,
  SquareTerminalIcon,
  StethoscopeIcon,
  StoreIcon,
  TimerIcon,
  UsersRoundIcon,
  WorkflowIcon,
  WrenchIcon,
  ZapIcon,
  type LucideIcon,
} from '@dshfiles/plugin-ui/icons'
import { cn } from '@dshfiles/plugin-ui/lib/utils'
import { PAGE_LINKS } from './settings-groups.js'
import { createElement, type CSSProperties, type ReactNode } from 'react'

/** A category's group, as Settings groups its entries. */
export type SettingsIconGroup =
  | 'general'
  | 'models'
  | 'agents'
  | 'tools'
  | 'projects'
  | 'hosts'
  | 'security'
  | 'notifications'
  | 'plugins'
  | 'about'
  | 'other'
  | 'pages'
  /** The thread sidebar's Developer block at the end of the column. */
  | 'developer'

/** The entries Settings places, by their exact (lower-case) name: one glyph each, never repeated in the column. */
const BY_LABEL: ReadonlyMap<string, LucideIcon> = new Map([
  // General
  ['general', SlidersHorizontalIcon],
  ['appearance', PaletteIcon],
  ['keyboard shortcuts', KeyboardIcon],
  ['thread list', ListIcon],
  ['layout', PanelsTopLeftIcon],
  ['status bar', PanelBottomIcon],
  ['composer', SquarePenIcon],
  ['transcript', MessageSquareTextIcon],
  ['editor', CodeIcon],
  ['archived threads', ArchiveIcon],
  ['language', LanguagesIcon],
  // Models & accounts: the accounts list and the one DeepSeek sign-in read apart.
  ['ai accounts', UsersRoundIcon],
  ['models', CpuIcon],
  ['model picker', ChevronsUpDownIcon],
  ['deepseek account', IdCardIcon],
  ['account', IdCardIcon],
  // Agents
  ['agent definitions', BotIcon],
  ['agents', BotIcon],
  ['agent presets', LayersIcon],
  ['subagents', WorkflowIcon],
  ['background jobs', TimerIcon],
  ['memory', BrainIcon],
  ['agent loop', RepeatIcon],
  // Tools & MCP: the servers agents call, and the endpoint DSH serves.
  ['mcp servers', PlugIcon],
  ['mcp endpoint', RadioTowerIcon],
  ['web search and fetch', GlobeIcon],
  ['browser (browse)', MousePointerClickIcon],
  ['jev', ScanTextIcon],
  // Projects & workspaces
  ['projects', FolderIcon],
  ['new thread', MessageSquarePlusIcon],
  ['thread workspaces', FolderGit2Icon],
  ['repository history', HistoryIcon],
  ['checks and tests', ListChecksIcon],
  ['preview and dev servers', AppWindowIcon],
  ['backlog', ListTodoIcon],
  ['pull requests', GitPullRequestIcon],
  ['automations', ZapIcon],
  // Hosts & network
  ['hosts', ServerIcon],
  ['network access', NetworkIcon],
  ['thread sharing', Share2Icon],
  // Security
  ['secrets', KeyRoundIcon],
  ['policies', ScrollTextIcon],
  ['shell sandbox', SquareTerminalIcon],
  ['thread cleanup', EraserIcon],
  ['thread log sharing', FileUpIcon],
  ['permission presets', ShieldCheckIcon],
  // Notifications
  ['thread notifications', BellIcon],
  // Plugins: what ships built in, what is installed, and where more come from.
  ['built-in plugins', PuzzleIcon],
  ['installed plugins', PackageIcon],
  ['plugins', PackageIcon],
  ['plugin market', StoreIcon],
  ['plugin updates', CircleArrowUpIcon],
  ['opencode plugins', BlocksIcon],
  ['capabilities hub', LayoutGridIcon],
  ['component gallery', ShapesIcon],
  ['plugin guide', BookOpenIcon],
  // About
  ['update dsh', RefreshCwIcon],
  ['getting started', CompassIcon],
  ['diagnostics', StethoscopeIcon],
])

/** What a category nobody listed is about, read from its name; its group's glyph otherwise. */
const BY_NAME: ReadonlyArray<readonly [RegExp, LucideIcon]> = [
  [/interface/u, SlidersHorizontalIcon],
  [/theme|colou?r/u, PaletteIcon],
  [/shortcut/u, KeyboardIcon],
  [/sidebar/u, ListIcon],
  [/pane|tabs/u, PanelsTopLeftIcon],
  [/prompt/u, SquarePenIcon],
  [/chat|turn/u, MessageSquareTextIcon],
  [/account/u, UsersRoundIcon],
  [/model/u, CpuIcon],
  [/agent/u, BotIcon],
  [/job/u, TimerIcon],
  [/mcp/u, PlugIcon],
  [/web|search|fetch/u, GlobeIcon],
  [/secret|key/u, KeyRoundIcon],
  [/polic|sandbox|security|privacy/u, ShieldIcon],
  [/notification/u, BellIcon],
  [/plugin|market|capabilit/u, PuzzleIcon],
  [/update|release/u, RefreshCwIcon],
  [/project|workspace|repositor/u, FolderIcon],
  [/host|network|machine/u, ServerIcon],
]

const BY_GROUP = {
  general: SlidersHorizontalIcon,
  models: CpuIcon,
  agents: BotIcon,
  tools: WrenchIcon,
  projects: FolderIcon,
  hosts: ServerIcon,
  security: ShieldIcon,
  notifications: BellIcon,
  plugins: PuzzleIcon,
  about: InfoIcon,
  other: CircleDashedIcon,
  pages: FileTextIcon,
  developer: ShapesIcon,
} as const satisfies Record<SettingsIconGroup, LucideIcon>

/** The secondary ink: the groups the ramp leaves neutral (Developer, Pages, About and the rest). */
const NEUTRAL = 'var(--dsw-alias-label-secondary)'

/** Two identity steps blended in OKLCH: the hue between theirs, at their lightness and chroma, in either scheme. */
const between = (a: number, b: number): string => `color-mix(in oklch, var(--dshx-identity-${String(a)}) 50%, var(--dshx-identity-${String(b)}))`

/**
 * Each group's identity tone (DESIGN.md › Colour roles: identity tells things apart and never says state). Council
 * round 8 B4: every group the column shows has its own tone, no grey group, and groups that follow each other sit 40° or
 * more apart. The ramp's six steps clear of the status hues (round 6 B3) go first — General sky 235, Models & accounts
 * violet 300, Agents rose 350, Tools & MCP copper 50, Projects olive 100, Plugins teal 195 — and the rest take the hue
 * between two steps (an OKLCH mix keeps the steps' lightness, so the 3:1 glyph holds in both schemes): Hosts azure 215,
 * Security orchid 325, Notifications moss 122, Pages aqua 170. That is every hue 20° clear of the status hues and of each
 * other, so the last groups repeat one six or more groups up: About copper (as Tools), Developer violet (as Models).
 * Green 145 and amber 70 stay out: they sit on the status hues.
 */
const TONE = {
  general: 'var(--dshx-identity-7)',
  models: 'var(--dshx-identity-2)',
  agents: 'var(--dshx-identity-4)',
  tools: 'var(--dshx-identity-3)',
  projects: 'var(--dshx-identity-6)',
  hosts: between(1, 7),
  security: between(2, 4),
  notifications: between(6, 5),
  plugins: 'var(--dshx-identity-1)',
  about: 'var(--dshx-identity-3)',
  other: NEUTRAL,
  pages: between(1, 5),
  developer: 'var(--dshx-identity-2)',
} as const satisfies Record<SettingsIconGroup, string>

const isGroup = (group: string): group is SettingsIconGroup => Object.hasOwn(BY_GROUP, group)

/** A group's tone, as a CSS colour value. */
const toneOf = (group: string): string => (isGroup(group) ? TONE[group] : NEUTRAL)

/** The custom property the glyph and tile classes read, set per element to its group's tone. */
const toneStyle = (group: string): CSSProperties & Record<'--settings-tone', string> => ({ '--settings-tone': toneOf(group) })

/** The glyph of one category: by its name, else by its group's. */
const glyphOf = (entry: { readonly label: string; readonly group: string }): LucideIcon => {
  const name = entry.label.trim().toLowerCase()
  const named = BY_LABEL.get(name) ?? BY_NAME.find(([pattern]) => pattern.test(name))?.[1]
  return named ?? (isGroup(entry.group) ? BY_GROUP[entry.group] : CircleDashedIcon)
}

/** The desktop column's mark: 16px in its group's tone, decorative (the row's label names it). */
export const SettingsEntryGlyph = (props: { readonly label: string; readonly group: string; readonly className?: string }): JSX.Element => (
  <span
    aria-hidden="true"
    data-settings-glyph={props.group}
    className={cn('dshx:inline-flex dshx:size-4 dshx:shrink-0 dshx:text-(--settings-tone)', props.className)}
    style={toneStyle(props.group)}
  >
    {createElement(glyphOf(props), { className: 'dshx:size-4', strokeWidth: 1.5 })}
  </span>
)

/** The phone root list's mark: a 28px tile, 14% of its group's tone, with the 16px glyph in the tone; decorative. */
export const SettingsEntryTile = (props: { readonly label: string; readonly group: string }): JSX.Element => (
  <span
    aria-hidden="true"
    data-settings-tile={props.group}
    className="dshx:inline-flex dshx:size-7 dshx:shrink-0 dshx:items-center dshx:justify-center dshx:rounded-md dshx:bg-(--settings-tone)/14 dshx:text-(--settings-tone)"
    style={toneStyle(props.group)}
  >
    {createElement(glyphOf(props), { className: 'dshx:size-4', strokeWidth: 1.75 })}
  </span>
)

/**
 * A page's own icon in its group's tone (council round 8 B4): the column's Pages and Developer rows keep the icon their
 * plugin registered, drawn in the group's tone like every category glyph, so no group reads grey; decorative.
 */
export const SettingsToneMark = (props: { readonly group: string; readonly children: ReactNode }): JSX.Element => (
  <span
    aria-hidden="true"
    data-settings-glyph={props.group}
    className="dshx:inline-flex dshx:size-4 dshx:shrink-0 dshx:items-center dshx:justify-center dshx:text-(--settings-tone)"
    style={toneStyle(props.group)}
  >
    {props.children}
  </span>
)

/**
 * The Settings pages that have their own stage tab (AI accounts, Plugins, Secrets…), each with the glyph and tone its
 * row carries in the Settings column, so its tab names the page rather than repeating the Settings gear (round nine B2).
 */
const pagePlaces = (): ReadonlyArray<{ readonly panelId: string; readonly glyph: LucideIcon; readonly tone: string }> =>
  PAGE_LINKS.map(page => ({ panelId: page.panelId, glyph: glyphOf(page), tone: toneOf(page.group) }))

export class SettingsIcons {
  static readonly glyphOf = glyphOf
  static readonly toneOf = toneOf
  static readonly pagePlaces = pagePlaces
}
