/**
 * How the list groups and orders rows: Authored, then Review requested,
 * then Others; within each group either merge readiness or the newest update first.
 */
import type { Involvement, PullRequestStats, PullRequestSummary } from './model.js'

export type GroupKey = 'authored' | 'review-requested' | 'others'
export type SortKey = 'ready' | 'updated'

export interface ListGroup {
  readonly key: GroupKey
  /** Empty when the list shows one involvement: the group needs no heading. */
  readonly label: string
  readonly items: readonly PullRequestSummary[]
}

const GROUP_LABEL = { authored: 'Authored', 'review-requested': 'Review requested', others: 'Others' } satisfies Record<GroupKey, string>
const GROUP_ORDER: readonly GroupKey[] = ['authored', 'review-requested', 'others']

const timeOf = (iso: string): number => {
  const parsed = Date.parse(iso)
  return Number.isNaN(parsed) ? 0 : parsed
}

export class PullRequestList {
  static groupOf(item: PullRequestSummary, viewer: string | null): GroupKey {
    if (viewer !== null && item.author?.login === viewer) return 'authored'
    return item.reviewRequested ? 'review-requested' : 'others'
  }

  /**
   * The merge-readiness tier, lower first: approved and passing, passing, draft or anything else, not open, then
   * conflicting. Conflicts are known only once the row's stats arrived.
   */
  static readinessTier(item: PullRequestSummary, stats: PullRequestStats | undefined): number {
    if (stats?.mergeable === 'CONFLICTING' && item.state === 'OPEN') return 4
    if (item.state !== 'OPEN') return 3
    if (item.isDraft) return 2
    if (item.checks === 'passing') return item.reviewDecision === 'APPROVED' ? 0 : 1
    return 2
  }

  static sort(items: readonly PullRequestSummary[], sort: SortKey, stats: ReadonlyMap<string, PullRequestStats>): readonly PullRequestSummary[] {
    const byRecency = (left: PullRequestSummary, right: PullRequestSummary): number => timeOf(right.updatedAt) - timeOf(left.updatedAt)
    if (sort === 'updated') return [...items].sort(byRecency)
    const size = (item: PullRequestSummary): number => {
      const known = stats.get(item.url)
      return known === undefined ? Number.POSITIVE_INFINITY : known.additions + known.deletions
    }
    return [...items].sort(
      (left, right) =>
        PullRequestList.readinessTier(left, stats.get(left.url)) - PullRequestList.readinessTier(right, stats.get(right.url)) ||
        (size(left) === size(right) ? 0 : size(left) < size(right) ? -1 : 1) ||
        byRecency(left, right),
    )
  }

  /** The groups the list shows: three labelled ones for every involvement, one unlabelled group otherwise. */
  static groups(input: {
    readonly items: readonly PullRequestSummary[]
    readonly viewer: string | null
    readonly involvement: Involvement
    readonly sort: SortKey
    readonly stats: ReadonlyMap<string, PullRequestStats>
  }): readonly ListGroup[] {
    if (input.involvement !== 'all') {
      const items = PullRequestList.sort(input.items, input.sort, input.stats)
      return items.length === 0 ? [] : [{ key: input.involvement === 'authored' ? 'authored' : 'review-requested', label: '', items }]
    }
    const byGroup = new Map<GroupKey, PullRequestSummary[]>(GROUP_ORDER.map(key => [key, []]))
    for (const item of input.items) byGroup.get(PullRequestList.groupOf(item, input.viewer))?.push(item)
    return GROUP_ORDER.flatMap(key => {
      const items = byGroup.get(key) ?? []
      return items.length === 0 ? [] : [{ key, label: GROUP_LABEL[key], items: PullRequestList.sort(items, input.sort, input.stats) }]
    })
  }

  /** The repositories the rows come from, for the repository filter. */
  static repositories(items: readonly PullRequestSummary[]): readonly string[] {
    return [...new Set(items.map(item => item.repo))].sort((left, right) => left.localeCompare(right))
  }
}
