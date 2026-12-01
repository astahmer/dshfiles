/**
 * The GitHub search strings behind the list. "Everything involving me" is two searches GitHub answers in parallel:
 * `involves:@me` (author, assignee, mention, commenter) and `review-requested:@me`, which `involves` does not cover.
 * One combined GraphQL query with both aliases took 5.5 s against 2.2 s for two concurrent calls (measured 2026-12-01).
 */
import type { InboxInput, InboxState, Involvement } from './model.js'

/** Which search a row came back from; `review-requested` marks the rows that need your review. */
export type SearchRole = 'involved' | 'review-requested' | 'authored'

export interface InboxSearch {
  readonly role: SearchRole
  readonly query: string
}

/**
 * Qualifiers the list sets itself (type, state, scope, sort, repository). A typed one is dropped so it cannot contradict
 * the filters; `label:`, `author:`, `review:`, `draft:`, `status:` and the rest pass through.
 */
const OWNED_QUALIFIER = /^-?(?:is|state|type|sort|in|involves|review-requested|user-review-requested|archived|repo):/iu

const STATE_QUALIFIERS = {
  open: 'is:open',
  closed: 'is:closed is:unmerged',
  merged: 'is:merged',
  all: '',
} satisfies Record<InboxState, string>

const SEARCHES = {
  all: [
    { role: 'involved', qualifier: 'involves:@me' },
    { role: 'review-requested', qualifier: 'review-requested:@me' },
  ],
  reviewing: [{ role: 'review-requested', qualifier: 'review-requested:@me' }],
  authored: [{ role: 'authored', qualifier: 'author:@me' }],
} satisfies Record<Involvement, readonly { readonly role: SearchRole; readonly qualifier: string }[]>

/** Whitespace-separated terms; a double-quoted phrase stays one term. */
const termsOf = (text: string): readonly string[] => text.match(/(?:[^\s"]+|"[^"]*")+/gu) ?? []

export class InboxQuery {
  /** The user's text without the qualifiers the list owns; `author:me` means you, as `author:@me` does. */
  static userTerms(text: string | undefined): string {
    return termsOf(text ?? '')
      .filter(term => !OWNED_QUALIFIER.test(term))
      .map(term => term.replace(/^(-?(?:author|assignee|mentions|commenter|reviewed-by)):me$/iu, '$1:@me'))
      .join(' ')
  }

  static searches(input: InboxInput): readonly InboxSearch[] {
    const shared = [
      'is:pr',
      'archived:false',
      STATE_QUALIFIERS[input.state ?? 'open'],
      input.repo === undefined ? '' : `repo:${input.repo}`,
      InboxQuery.userTerms(input.query),
      'sort:updated-desc',
    ]
    return SEARCHES[input.involvement ?? 'all'].map(search => ({
      role: search.role,
      query: [search.qualifier, ...shared].filter(part => part.length > 0).join(' '),
    }))
  }
}
