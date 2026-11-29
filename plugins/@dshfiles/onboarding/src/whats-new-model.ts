import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'

/** Where a registry install (no checkout on this Host) reads the same history. */
export const COMMITS_URL = 'https://github.com/astahmer/dshfiles/commits/main'

/** Separates the fields of one history line; neither jj nor git puts it in a title. */
export const FIELD = '\u001f'

export const DEFAULT_LIMIT = 50
export const MAX_LIMIT = 200

const TITLE = /^(feat|fix)\(([^)]+)\)(!)?:\s*(\S.*)$/u
const SAFE_REF = /^[A-Za-z0-9_][A-Za-z0-9._/-]{0,99}$/u
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/u

const isoInstant = Schema.String.check(Schema.isPattern(TIMESTAMP))
const commitId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{12,64}$/u))

/** `<commit id>␟<committer time, ISO 8601>␟<first line>`: the line format both `jj log -T` and `git log --format` print here. */
const logLineSchema = Schema.Tuple([commitId, isoInstant, Schema.String])
const decodeLogLine = Schema.decodeUnknownOption(logLineSchema)

/** `<name>␟<remote, empty when local>␟<commit id>`: one jj bookmark or git ref. */
const refLineSchema = Schema.Tuple([Schema.String.check(Schema.isPattern(SAFE_REF)), Schema.String, commitId])
const decodeRefLine = Schema.decodeUnknownOption(refLineSchema)

export const whatsNewEntrySchema = Schema.Struct({
  commit: Schema.String,
  plugin: Schema.String,
  kind: Schema.Literals(['feat', 'fix']),
  breaking: Schema.Boolean,
  summary: Schema.String,
  /** Committer time, so a change reads as new when it landed, not when it was first written. */
  date: Schema.String,
})

export type WhatsNewEntry = typeof whatsNewEntrySchema.Type

/**
 * One feature a user can find that is new since the window's oldest feature commit of its plugin, in the catalog's
 * words (round ten 10b: commit subjects such as "Publish the plugin count as a dshx module" are not news to a user).
 */
export const whatsNewFeatureSchema = Schema.Struct({
  key: Schema.String,
  plugin: Schema.String,
  title: Schema.String,
  summary: Schema.String,
  /** `added`: the catalog had no such feature before; `renamed`: its title changed, so what it does changed. */
  change: Schema.Literals(['added', 'renamed']),
  /** The newest feature commit of its plugin: when it landed, as far as history says. */
  date: Schema.String,
})

export type WhatsNewFeature = typeof whatsNewFeatureSchema.Type

export const upstreamSchema = Schema.Struct({
  remote: Schema.String,
  bookmark: Schema.String,
  entries: Schema.Array(whatsNewEntrySchema),
  more: Schema.Boolean,
  fetchCommand: Schema.String,
})

export type Upstream = typeof upstreamSchema.Type

export const whatsNewPluginSchema = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  features: Schema.Number,
  /** The plugin has UI a user can find; a Host that predates this field sends none, read as true. */
  ui: Schema.optional(Schema.Boolean),
})

export type WhatsNewPlugin = typeof whatsNewPluginSchema.Type

export const whatsNewSchema = Schema.Union([
  Schema.Struct({ state: Schema.Literal('off') }),
  Schema.Struct({ state: Schema.Literal('no-checkout'), reason: Schema.String, commitsUrl: Schema.String }),
  Schema.Struct({ state: Schema.Literal('unreadable'), reason: Schema.String, commitsUrl: Schema.String }),
  Schema.Struct({
    state: Schema.Literal('ready'),
    vcs: Schema.Literals(['jj', 'git']),
    /** The local bookmark or branch the history was read from; null reads `@` (jj) or `HEAD` (git). */
    bookmark: Schema.NullOr(Schema.String),
    entries: Schema.Array(whatsNewEntrySchema),
    more: Schema.Boolean,
    upstream: Schema.Array(upstreamSchema),
    plugins: Schema.Array(whatsNewPluginSchema),
    /** Catalog features new in the window; absent from a Host that predates it, which the page reads as commits. */
    features: Schema.optional(Schema.Array(whatsNewFeatureSchema)),
    commitsUrl: Schema.String,
  }),
])

export type WhatsNew = typeof whatsNewSchema.Type
export type WhatsNewReady = Extract<WhatsNew, { readonly state: 'ready' }>

export const whatsNewInputSchema = Schema.Struct({
  limit: Schema.optional(Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 1, maximum: MAX_LIMIT }))),
  plugin: Schema.optional(Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/u))),
  /** Only changes that landed after this instant (ISO 8601). */
  since: Schema.optional(isoInstant),
})

export type WhatsNewInput = typeof whatsNewInputSchema.Type

/** One local or remote ref as either VCS lists it. */
interface RefFact {
  readonly name: string
  readonly remote: string | null
  readonly commit: string
}

export interface UpstreamTarget {
  readonly remote: string
  readonly bookmark: string
}

/** The local trunk history is read from, and the remotes compared with it. */
interface UpstreamPlan {
  readonly bookmark: string | null
  readonly targets: readonly UpstreamTarget[]
}

/** One entry per owned plugin a `feat(…)` / `fix(…)` title scopes; any other line is dropped. */
const parseLog = (input: { readonly output: string; readonly owned: ReadonlySet<string> }): readonly WhatsNewEntry[] => {
  const seen = new Set<string>()
  const entries = input.output.split('\n').flatMap(line => {
    const decoded = decodeLogLine(line.split(FIELD))
    if (Option.isNone(decoded)) return []
    const [commit, date, title] = decoded.value
    const match = TITLE.exec(title.trim())
    if (match === null) return []
    const [, kind, scopes = '', bang, summary = ''] = match
    const instant = new Date(date).toISOString()
    return scopes
      .split(/[,\s]+/u)
      .filter(scope => input.owned.has(scope))
      .flatMap(plugin => {
        const key = `${commit}:${plugin}`
        if (seen.has(key)) return []
        seen.add(key)
        return [
          { commit: commit.slice(0, 12), plugin, kind: kind === 'fix' ? ('fix' as const) : ('feat' as const), breaking: bang === '!', summary, date: instant },
        ]
      })
  })
  return entries.toSorted((left, right) => right.date.localeCompare(left.date))
}

/** jj bookmark lines as printed; jj's `git` pseudo-remote mirrors the colocated repository, so it is not a remote. */
const parseJjRefs = (output: string): readonly RefFact[] =>
  output.split('\n').flatMap(line => {
    const decoded = decodeRefLine(line.split(FIELD))
    if (Option.isNone(decoded)) return []
    const [name, remote, commit] = decoded.value
    if (remote === 'git' || (remote !== '' && !SAFE_REF.test(remote))) return []
    return [{ name, remote: remote === '' ? null : remote, commit }]
  })

/** `git for-each-ref` lines (`<refname>␟<commit>`), split on the remote names `git remote` printed. */
const parseGitRefs = (input: { readonly refs: string; readonly remotes: string }): readonly RefFact[] => {
  const remotes = input.remotes
    .split('\n')
    .map(remote => remote.trim())
    .filter(remote => SAFE_REF.test(remote))
    .toSorted((left, right) => right.length - left.length)
  return input.refs.split('\n').flatMap((line): readonly RefFact[] => {
    const [refname = '', commit = ''] = line.split(FIELD)
    if (refname.startsWith('refs/heads/')) {
      const decoded = decodeRefLine([refname.slice('refs/heads/'.length), '', commit])
      return Option.isNone(decoded) ? [] : [{ name: decoded.value[0], remote: null, commit }]
    }
    const remote = remotes.find(candidate => refname.startsWith(`refs/remotes/${candidate}/`))
    if (remote === undefined) return []
    const decoded = decodeRefLine([refname.slice(`refs/remotes/${remote}/`.length), remote, commit])
    if (Option.isNone(decoded) || decoded.value[0] === 'HEAD') return []
    return [{ name: decoded.value[0], remote, commit }]
  })
}

const TRUNK_NAMES = ['main', 'master', 'trunk'] as const

/**
 * The local bookmark history is read from (git: the checked-out branch; jj: the first of main, master, trunk that
 * exists locally), and every remote whose bookmark of that name points elsewhere. Remote names come from the
 * repository; none is assumed.
 */
const upstreamTargets = (input: { readonly refs: readonly RefFact[]; readonly current: string | null }): UpstreamPlan => {
  const local = new Map(input.refs.filter(ref => ref.remote === null).map(ref => [ref.name, ref.commit] as const))
  const bookmark = input.current !== null && local.has(input.current) ? input.current : (TRUNK_NAMES.find(name => local.has(name)) ?? null)
  if (bookmark === null) return { bookmark, targets: [] }
  const targets = input.refs.flatMap(ref =>
    ref.remote !== null && ref.name === bookmark && ref.commit !== local.get(bookmark) ? [{ remote: ref.remote, bookmark }] : [],
  )
  return { bookmark, targets: targets.slice(0, 4) }
}

/** The request's slice of the newest entries: one plugin, after one instant, bounded. */
const select = (input: { readonly entries: readonly WhatsNewEntry[]; readonly request: WhatsNewInput }) => {
  const since = input.request.since === undefined ? null : new Date(input.request.since).toISOString()
  const matching = input.entries.filter(
    entry => (input.request.plugin === undefined || entry.plugin === input.request.plugin) && (since === null || entry.date > since),
  )
  const limit = input.request.limit ?? DEFAULT_LIMIT
  return { entries: matching.slice(0, limit), more: matching.length > limit }
}

export type WindowEntry = WhatsNewEntry & { readonly isNew: boolean }

/**
 * Since your last visit: entries after the browser's last-seen instant are new. With no instant yet (first visit),
 * none is, so the latest changes read as a list, not a wall of badges. Entries stay newest first.
 */
const windowOf = (input: { readonly value: WhatsNewReady; readonly lastSeen: string | null }) => {
  const entries: readonly WindowEntry[] = input.value.entries.map(entry => ({ ...entry, isNew: input.lastSeen !== null && entry.date > input.lastSeen }))
  return {
    newCount: entries.filter(entry => entry.isNew).length,
    newest: input.value.entries[0]?.date ?? null,
    entries,
  }
}

/** What the section leads with: what was added or changed for a user. Fixes stay one click away, under Show all. */
const FEATURED = 5

/**
 * The changes a user came for, newest first: features and breaking changes of plugins with UI a user can find. Fixes
 * are counted, never listed, and a Host-only plugin's feature ("Hold a delegation while the host is out of
 * descriptors") is plumbing, not news. Round ten found the section still listing every commit subject behind "Show
 * all 50 changes": that expander now shows only the remaining features.
 */
const features = <Entry extends WhatsNewEntry>(entries: readonly Entry[], plugins: readonly WhatsNewPlugin[] = []): readonly Entry[] => {
  const hostOnly = new Set(plugins.flatMap(plugin => (plugin.ui === false ? [plugin.name] : [])))
  const seen = new Set<string>()
  return entries.filter(entry => {
    if (!(entry.kind === 'feat' || entry.breaking) || hostOnly.has(entry.plugin)) return false
    // One commit that scopes two plugins is one feature to a reader.
    if (seen.has(entry.commit)) return false
    seen.add(entry.commit)
    return true
  })
}

const featured = <Entry extends WhatsNewEntry>(entries: readonly Entry[], plugins: readonly WhatsNewPlugin[] = []): readonly Entry[] =>
  features(entries, plugins).slice(0, FEATURED)

/** An older `dshx.features.json`, as far as What's new reads it; each feature is decoded on its own. */
const baselineCatalogSchema = Schema.fromJsonString(Schema.Struct({ features: Schema.Array(Schema.Unknown) }))
const baselineFeatureSchema = Schema.Struct({ id: Schema.String, title: Schema.optional(Schema.Unknown) })

/** A plugin's `dshx.features.json` at an older revision: feature id → title, or null when it does not parse. */
const baselineTitles = (json: string): ReadonlyMap<string, string> | null => {
  const catalog = Schema.decodeUnknownOption(baselineCatalogSchema)(json)
  if (Option.isNone(catalog)) return null
  const titles = new Map<string, string>()
  for (const item of catalog.value.features) {
    const feature = Schema.decodeUnknownOption(baselineFeatureSchema)(item)
    if (Option.isNone(feature)) continue
    // A feature without a string title still counts as existing then.
    titles.set(
      feature.value.id,
      Option.getOrElse(Schema.decodeUnknownOption(Schema.String)(feature.value.title), () => ''),
    )
  }
  return titles
}

interface CatalogFeatureFacts {
  readonly key: string
  readonly plugin: string
  readonly id: string
  readonly title: string
  readonly summary: string
  readonly currentSurface: string | null
  readonly reach: readonly unknown[]
}

/** A feature a user can find: the catalog names where it is, or how to walk to it. */
const userFacing = (feature: CatalogFeatureFacts): boolean => feature.currentSurface !== null || feature.reach.length > 0

const MAX_FEATURES = 30

/**
 * The features new since each plugin's baseline (its `dshx.features.json` before the window's oldest feature commit of
 * that plugin), newest plugin first: added ids, and features whose title changed. A reworded summary is not news. A
 * plugin whose baseline could not be read is skipped rather than reported whole.
 */
const featureChanges = (input: {
  readonly catalog: readonly CatalogFeatureFacts[]
  readonly baselines: ReadonlyMap<string, ReadonlyMap<string, string>>
  readonly dates: ReadonlyMap<string, string>
}): readonly WhatsNewFeature[] =>
  input.catalog
    .flatMap((feature): readonly WhatsNewFeature[] => {
      const before = input.baselines.get(feature.plugin)
      const date = input.dates.get(feature.plugin)
      if (before === undefined || date === undefined || !userFacing(feature)) return []
      const previous = before.get(feature.id)
      if (previous !== undefined && previous === feature.title) return []
      return [
        {
          key: feature.key,
          plugin: feature.plugin,
          title: feature.title,
          summary: feature.summary,
          change: previous === undefined ? 'added' : 'renamed',
          date,
        },
      ]
    })
    .toSorted((left, right) => right.date.localeCompare(left.date))
    .slice(0, MAX_FEATURES)

/** Per plugin, the window's oldest feature commit (the baseline is its parent) and newest feature date. */
const featureWindow = (entries: readonly WhatsNewEntry[]): ReadonlyMap<string, { readonly oldest: string; readonly newest: string }> => {
  const window = new Map<string, { oldest: string; newest: string }>()
  for (const entry of entries) {
    if (entry.kind !== 'feat') continue
    const known = window.get(entry.plugin)
    // Entries are newest first: the first one seen is the newest, the last the oldest.
    window.set(entry.plugin, known === undefined ? { oldest: entry.commit, newest: entry.date } : { ...known, oldest: entry.commit })
  }
  return window
}

/** How many fixes the window holds: said as a count beside the features, never as a list of repairs. */
const fixCount = (entries: readonly WhatsNewEntry[]): number =>
  new Set(entries.flatMap(entry => (entry.kind === 'fix' && !entry.breaking ? [entry.commit] : []))).size

const DAY_MS = 24 * 60 * 60 * 1000
const startOfDay = (instant: Date): number => new Date(instant.getFullYear(), instant.getMonth(), instant.getDate()).getTime()

/**
 * When a change landed, the way a person says it: Today, Yesterday, a few days ago, then the date in the reader's
 * locale (with the year once it is not this one). Never an ISO timestamp.
 */
const dateLabel = (date: string, now: Date, locale?: string): string => {
  const landed = new Date(date)
  const days = Math.round((startOfDay(now) - startOfDay(landed)) / DAY_MS)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days < 7) return `${String(days)} days ago`
  return landed.toLocaleDateString(locale, {
    day: 'numeric',
    month: 'short',
    ...(landed.getFullYear() === now.getFullYear() ? undefined : { year: 'numeric' }),
  })
}

/** A change summary as a sentence for people: the commit title's type and scope are already gone, so only the case. */
const sentence = (summary: string): string => `${summary.charAt(0).toLocaleUpperCase()}${summary.slice(1)}`

const day = (date: string): string => date.slice(0, 10)

const entryLine = (entry: WhatsNewEntry): string =>
  `- ${day(entry.date)} ${entry.kind}${entry.breaking ? '!' : ''}(${entry.plugin}): ${entry.summary} (${entry.commit})`

const MAX_RENDER = 6_000

/** Compact text for the agent transcript; the structured value carries every entry. */
const render = (value: WhatsNew): string => {
  if (value.state === 'off') return "What's new is off (onboarding setting `whatsNew`). Turn it on in Settings › Plugins › onboarding to read history."
  if (value.state !== 'ready') return `What's new cannot read history here: ${value.reason} The same changes are listed at ${value.commitsUrl}.`
  const local = value.entries.length === 0 ? ['No feat or fix change to an owned plugin in this history.'] : value.entries.map(entryLine)
  const upstream = value.upstream.flatMap(target => [
    '',
    `## ${target.bookmark}@${target.remote}: ${String(target.entries.length)}${target.more ? '+' : ''} not in your ${target.bookmark} (as of the last fetch; \`${target.fetchCommand}\` updates it)`,
    ...target.entries.map(entryLine),
  ])
  // The features the window added or renamed, in the catalog's words: what the page lists (round ten 10b).
  const features =
    value.features === undefined || value.features.length === 0
      ? []
      : [
          '',
          '## Features new or renamed in this window',
          ...value.features.map(feature => `- ${day(feature.date)} ${feature.change} ${feature.key}: ${feature.summary}`),
        ]
  const text = [`## What's new (${value.vcs}, ${value.bookmark ?? 'current'}${value.more ? ', newest only' : ''})`, ...features, ...local, ...upstream].join(
    '\n',
  )
  return text.length > MAX_RENDER ? `${text.slice(0, MAX_RENDER)}\n…` : text
}

export class WhatsNewModel {
  static readonly parseLog = parseLog
  static readonly parseJjRefs = parseJjRefs
  static readonly parseGitRefs = parseGitRefs
  static readonly upstreamTargets = upstreamTargets
  static readonly select = select
  static readonly window = windowOf
  static readonly featured = featured
  static readonly FEATURED = FEATURED
  static readonly features = features
  static readonly fixCount = fixCount
  static readonly baselineTitles = baselineTitles
  static readonly featureChanges = featureChanges
  static readonly featureWindow = featureWindow
  static readonly dateLabel = dateLabel
  static readonly sentence = sentence
  static readonly render = render
}
