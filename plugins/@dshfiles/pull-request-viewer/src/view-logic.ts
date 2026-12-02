/**
 * The pure rules behind the detail and thread views, kept apart from their components so they test without a DOM.
 */
import { PullRequestUrl, type Commit, type TimelineItem } from './model.js'
import type { ThreadLink } from './services.js'

export type TimelineEntry = { readonly kind: 'item'; readonly item: TimelineItem } | { readonly kind: 'commits'; readonly commits: readonly Commit[] }

/** Newest first, with each run of consecutive commits as one entry. */
const timelineEntries = (timeline: readonly TimelineItem[]): readonly TimelineEntry[] => {
  const entries: TimelineEntry[] = []
  for (const item of [...timeline].reverse()) {
    const last = entries.at(-1)
    if (item.kind === 'commit' && last?.kind === 'commits') entries[entries.length - 1] = { kind: 'commits', commits: [...last.commits, item.commit] }
    else if (item.kind === 'commit') entries.push({ kind: 'commits', commits: [item.commit] })
    else entries.push({ kind: 'item', item })
  }
  return entries
}

/** The link a thread opens on: its first open pull request, else its first. */
const defaultLink = (links: readonly ThreadLink[]): ThreadLink | undefined => links.find(link => link.state === 'OPEN') ?? links[0]

export type LinkTarget = { readonly url: string } | { readonly number: number }

/** A pasted reference as a link target: a github.com pull request URL, or `42` / `#42` in the thread's repository. */
const parseLinkReference = (text: string): LinkTarget | undefined => {
  const trimmed = text.trim()
  const parsed = PullRequestUrl.parse(trimmed)
  if (parsed !== undefined) return { url: PullRequestUrl.of(parsed.repo, parsed.number) }
  const number = /^#?([1-9]\d{0,8})$/u.exec(trimmed)?.[1]
  return number === undefined ? undefined : { number: Number(number) }
}

/**
 * GitHub-flavoured Markdown as the Host renderer can show it: GitHub hides HTML comments (pull request templates are
 * full of them) and renders `<details><summary>`, which the Host renderer would print as text. Comments go, a summary
 * becomes a bold line and the remaining layout tags are dropped; code fences are left as they are.
 */
const githubMarkdown = (text: string): string =>
  text
    .split(/(```[\s\S]*?```)/u)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part
            .replace(/<!--[\s\S]*?(?:-->|$)/gu, '')
            .replace(/<summary>\s*([\s\S]*?)\s*<\/summary>/giu, (_match, inner: string) => `\n**${inner.replace(/<\/?(?:strong|b)>/giu, '').trim()}**\n`)
            .replace(/<\/?(?:details|summary)[^>]*>/giu, '')
            .replace(/<br\s*\/?>/giu, '\n')
            .replace(/<\/?(?:strong|b)>/giu, '**'),
    )
    .join('')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()

export class ViewLogic {
  static readonly githubMarkdown = githubMarkdown
  static readonly timelineEntries = timelineEntries
  static readonly defaultLink = defaultLink
  static readonly parseLinkReference = parseLinkReference
}
