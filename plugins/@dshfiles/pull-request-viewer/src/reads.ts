/**
 * The viewer's GitHub reads: the list, row sizes, one pull request's detail and its changed files. Every read goes
 * through gh, and each answer is kept briefly (list 30 s, detail and files 60 s, sizes 5 min) so the page, the thread
 * view and an agent asking for the same pull request share one gh call; `refresh` reads again. Failures are not kept.
 */
import { Cache, Clock, Context, Duration, Effect, Exit, Layer, Option, Result, Schema } from 'effect'
import { Gh, GhFailed, type GhFailureReason } from './gh.js'
import { GitHubRead } from './github-read.js'
import {
  INBOX_DEFAULT_LIMIT,
  inboxStateSchema,
  involvementSchema,
  MAX_FILES,
  MAX_PATCH_BYTES,
  PullRequestUrl,
  type DetailInput,
  type FilesOutput,
  type InboxInput,
  type InboxOutput,
  type PullRequestDetail,
  type PullRequestStats,
  type StatsOutput,
} from './model.js'
import { InboxQuery } from './search-query.js'

const LIST_TTL = Duration.seconds(30)
const DETAIL_TTL = Duration.seconds(60)
const STATS_TTL = Duration.minutes(5)
const FILES_PAGE = 100
/** Reasons that mean nothing can be read until the user fixes gh; the list shows them as a recovery, not an error. */
const UNAVAILABLE: ReadonlySet<GhFailureReason> = new Set(['missing', 'signed-out'])

const keepSuccess =
  (ttl: Duration.Duration) =>
  <A, E>(exit: Exit.Exit<A, E>): Duration.Duration =>
    Exit.isSuccess(exit) ? ttl : Duration.zero

/** The list key: the filters that change GitHub's answer, normalized, as one string the cache compares by value. */
const inboxKeySchema = Schema.fromJsonString(
  Schema.Struct({ state: inboxStateSchema, involvement: involvementSchema, repo: Schema.String, query: Schema.String, limit: Schema.Number }),
)
const encodeInboxKey = Schema.encodeSync(inboxKeySchema)
const decodeInboxKey = Schema.decodeUnknownSync(inboxKeySchema)
const inboxKey = (input: InboxInput): string =>
  encodeInboxKey({
    state: input.state ?? 'open',
    involvement: input.involvement ?? 'all',
    repo: input.repo ?? '',
    query: InboxQuery.userTerms(input.query),
    limit: input.limit ?? INBOX_DEFAULT_LIMIT,
  })

export class PullRequestReads extends Context.Service<
  PullRequestReads,
  {
    readonly inbox: (input: InboxInput) => Effect.Effect<InboxOutput, GhFailed>
    readonly stats: (urls: readonly string[]) => Effect.Effect<StatsOutput, GhFailed>
    readonly detail: (input: DetailInput) => Effect.Effect<PullRequestDetail, GhFailed>
    readonly files: (input: DetailInput) => Effect.Effect<FilesOutput, GhFailed>
  }
>()('@dshfiles/pull-request-viewer/PullRequestReads') {
  static readonly make = Effect.gen(function* () {
    const gh = yield* Gh

    const readInbox = Effect.fn('pull request viewer inbox')(function* (key: string) {
      const { state, involvement, repo, query, limit } = decodeInboxKey(key)
      const searches = InboxQuery.searches({ state, involvement, ...(repo.length > 0 && { repo }), query })
      yield* Effect.annotateCurrentSpan({ 'github.search.count': searches.length, 'github.search.limit': limit })
      const answers = yield* Effect.forEach(
        searches,
        search =>
          gh
            .run({
              operation: 'search',
              args: ['api', 'graphql', '-f', `query=${GitHubRead.searchQuery()}`, '-f', `q=${search.query}`, '-F', `first=${String(limit)}`],
              attributes: { 'github.search.role': search.role },
            })
            .pipe(
              Effect.flatMap(output =>
                Option.match(GitHubRead.search(output.stdout, search.role), {
                  onNone: () => Effect.fail(new GhFailed({ operation: 'search', reason: 'invalid-response' })),
                  onSome: Effect.succeed,
                }),
              ),
              Effect.result,
            ),
        { concurrency: 'unbounded' },
      )
      const fetchedAt = yield* Clock.currentTimeMillis
      const read = answers.flatMap(answer => (Result.isSuccess(answer) ? [answer.success] : []))
      const failed = answers.flatMap(answer => (Result.isFailure(answer) ? [answer.failure] : []))
      const blocking = failed.find(failure => UNAVAILABLE.has(failure.reason))
      if (read.length === 0) {
        if (blocking !== undefined)
          return {
            viewer: null,
            items: [],
            truncated: false,
            fetchedAt,
            unavailable: { reason: blocking.reason === 'missing' ? 'gh-missing' : 'signed-out', message: blocking.message },
            failures: [],
          } satisfies InboxOutput
        const [first] = failed
        if (first !== undefined) return yield* first
      }
      const items = GitHubRead.mergeSearches(read.map(answer => answer.items))
      return {
        viewer: read[0]?.viewer ?? null,
        items,
        truncated: read.some(answer => answer.total > answer.items.length),
        fetchedAt,
        failures: failed.map(failure => failure.message),
      } satisfies InboxOutput
    })

    const readStats = Effect.fn('pull request viewer stats')(function* (urls: readonly string[]) {
      const targets = urls.flatMap(url => {
        const parsed = PullRequestUrl.parse(url)
        return parsed === undefined ? [] : [parsed]
      })
      yield* Effect.annotateCurrentSpan({ 'github.pull_request.count': targets.length })
      if (targets.length === 0) return []
      const output = yield* gh.run({ operation: 'stats', args: ['api', 'graphql', '-f', `query=${GitHubRead.statsQuery(targets)}`] })
      return GitHubRead.stats(output.stdout)
    })

    const readDetail = Effect.fn('pull request viewer detail')(function* (url: string) {
      const target = PullRequestUrl.parse(url)
      if (target === undefined) return yield* new GhFailed({ operation: 'detail', reason: 'not-found', detail: 'not a github.com pull request URL' })
      yield* Effect.annotateCurrentSpan({ 'github.repository': target.repo, 'github.pull_request.number': target.number })
      const output = yield* gh.run({
        operation: 'detail',
        args: [
          'api',
          'graphql',
          '-f',
          `query=${GitHubRead.detailQuery}`,
          '-f',
          `owner=${target.owner}`,
          '-f',
          `name=${target.name}`,
          '-F',
          `number=${String(target.number)}`,
        ],
        attributes: { 'github.repository': target.repo, 'github.pull_request.number': target.number },
      })
      const detail = GitHubRead.detail(output.stdout, yield* Clock.currentTimeMillis)
      if (detail === undefined) return yield* new GhFailed({ operation: 'detail', reason: 'invalid-response' })
      if (detail === null) return yield* new GhFailed({ operation: 'detail', reason: 'not-found', detail: `${target.repo}#${String(target.number)}` })
      return detail
    })

    const readFiles = Effect.fn('pull request viewer files')(function* (url: string) {
      const target = PullRequestUrl.parse(url)
      if (target === undefined) return yield* new GhFailed({ operation: 'files', reason: 'not-found', detail: 'not a github.com pull request URL' })
      yield* Effect.annotateCurrentSpan({ 'github.repository': target.repo, 'github.pull_request.number': target.number })
      const files: FilesOutput['files'][number][] = []
      const patches: string[] = []
      let bytes = 0
      let truncated = false
      for (let page = 1; files.length < MAX_FILES; page += 1) {
        const output = yield* gh.run({
          operation: 'files',
          args: ['api', `repos/${target.repo}/pulls/${String(target.number)}/files?per_page=${String(FILES_PAGE)}&page=${String(page)}`],
          attributes: { 'github.repository': target.repo, 'github.pull_request.number': target.number, 'github.files.page': page },
        })
        const rows = GitHubRead.filesPage(output.stdout)
        if (rows === undefined) return yield* new GhFailed({ operation: 'files', reason: 'invalid-response' })
        for (const row of rows) {
          const patch = GitHubRead.patchOf(row)
          if (bytes + patch.length > MAX_PATCH_BYTES) {
            truncated = true
            break
          }
          bytes += patch.length
          files.push(GitHubRead.changedFileOf(row))
          patches.push(patch)
        }
        if (truncated || rows.length < FILES_PAGE) break
        if (files.length >= MAX_FILES) truncated = true
      }
      yield* Effect.annotateCurrentSpan({ 'github.files.count': files.length, 'github.files.truncated': truncated })
      return { files, patch: patches.join(''), truncated, fetchedAt: yield* Clock.currentTimeMillis } satisfies FilesOutput
    })

    const inboxCache = yield* Cache.makeWith(readInbox, { capacity: 32, timeToLive: keepSuccess(LIST_TTL) })
    const detailCache = yield* Cache.makeWith(readDetail, { capacity: 64, timeToLive: keepSuccess(DETAIL_TTL) })
    const filesCache = yield* Cache.makeWith(readFiles, { capacity: 16, timeToLive: keepSuccess(DETAIL_TTL) })
    /** Sizes per URL, filled by the batched reads; a row's size changes rarely, so a longer TTL is fine. */
    const statsCache = yield* Cache.make<string, PullRequestStats | null>({ capacity: 1_000, timeToLive: STATS_TTL, lookup: () => Effect.succeed(null) })

    const fresh = <A>(cache: Cache.Cache<string, A, GhFailed>, key: string, refresh: boolean | undefined) =>
      refresh === true ? Effect.andThen(Cache.invalidate(cache, key), Cache.get(cache, key)) : Cache.get(cache, key)

    const stats = Effect.fn('pull request viewer stats batch')(function* (urls: readonly string[]) {
      const known = yield* Effect.forEach(urls, url => Effect.map(Cache.getOption(statsCache, url), value => [url, Option.getOrNull(value)] as const))
      const missing = known.flatMap(([url, value]) => (value === null ? [url] : []))
      const read = missing.length === 0 ? [] : yield* readStats(missing)
      yield* Effect.forEach(read, row => Cache.set(statsCache, row.url, row), { discard: true })
      const byUrl = new Map<string, PullRequestStats>([
        ...known.flatMap(([url, value]) => (value === null ? [] : [[url, value] as const])),
        ...read.map(row => [row.url, row] as const),
      ])
      return {
        stats: urls.flatMap(url => byUrl.get(url) ?? []),
        failed: missing.filter(url => !byUrl.has(url)),
      } satisfies StatsOutput
    })

    return PullRequestReads.of({
      inbox: input => fresh(inboxCache, inboxKey(input), input.refresh),
      stats,
      detail: input => fresh(detailCache, input.url, input.refresh),
      files: input => fresh(filesCache, input.url, input.refresh),
    })
  })

  static readonly layer = Layer.effect(PullRequestReads, PullRequestReads.make)
}
