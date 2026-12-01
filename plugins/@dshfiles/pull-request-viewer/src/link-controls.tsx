/**
 * Linking a pull request and a thread, both ways round: from the page ("Link to thread", the linked threads list) and
 * from a thread (paste a URL or `#42`, or take the pull request of its branch). The links are `@dshfiles/pull-requests`'
 * own, so its watcher, the Land card and the agent's `pull_request_list` see the same ones.
 */
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { Combobox } from '@dshfiles/plugin-ui/components/ui/combobox'
import { Input } from '@dshfiles/plugin-ui/components/ui/input'
import { errorMessage } from '@dshfiles/plugin-ui/query'
import { ExternalLinkIcon, LinkIcon, MessageSquareIcon, UnlinkIcon } from '@dshfiles/plugin-ui/icons'
import { cn } from '@dshfiles/plugin-ui/lib/utils'
import { useState, type FormEvent, type ReactNode } from 'react'
import { useLinkedThreads, useLinkMutations } from './queries.js'
import { useViewerServices } from './services.js'
import { ViewLogic } from './view-logic.js'

const UNAVAILABLE =
  'Linking needs the plugin that links GitHub pull requests to threads, and this profile does not load it. Turn it on in Settings › Plugins, then reload.'

/** The page's "Link to thread" picker: every top-level thread that does not link this pull request yet. */
export const LinkToThreadPicker = (props: { readonly url: string; readonly compact?: boolean }): JSX.Element | null => {
  const services = useViewerServices()
  const { links } = useLinkedThreads(props.url)
  const { link } = useLinkMutations()
  if (services.links === undefined) return null
  const linked = new Set(links.map(entry => entry.sessionId))
  const options = services
    .threads()
    .filter(thread => !linked.has(thread.sessionId))
    .map(thread => ({ value: thread.sessionId, label: thread.title.length > 0 ? thread.title : 'Untitled thread' }))
  return (
    <Combobox
      label="Link to thread"
      value=""
      options={options}
      searchAbove={0}
      searchPlaceholder="Search threads"
      emptyLabel="No other threads"
      align="end"
      disabled={link.isPending}
      onValueChange={sessionId => link.mutate({ sessionId, url: props.url })}
      triggerClassName="dshx:h-7 dshx:w-auto dshx:shrink dshx:gap-1.5 dshx:px-2 dshx:text-xs"
      triggerContent={
        <span className="dshx:inline-flex dshx:min-w-0 dshx:items-center dshx:gap-1.5">
          <LinkIcon aria-hidden className="dshx:size-3.5 dshx:shrink-0" />
          <span className={cn('dshx:truncate', props.compact === true && 'dshx:sr-only')}>Link to thread</span>
        </span>
      }
    />
  )
}

/** The threads that link this pull request, each one click away, with Unlink. */
export const LinkedThreads = (props: { readonly url: string }): JSX.Element | null => {
  const services = useViewerServices()
  const { links } = useLinkedThreads(props.url)
  const { unlink } = useLinkMutations()
  if (services.links === undefined || links.length === 0) return null
  return (
    <section aria-label="Linked threads" className="dshx:flex dshx:flex-col dshx:gap-1.5">
      <h3 className="dshx:text-xs dshx:font-medium dshx:text-muted-foreground">Linked threads</h3>
      <ul className="dshx:flex dshx:flex-col dshx:gap-1">
        {links.map(entry => {
          const title = services.thread(entry.sessionId)?.title ?? 'Thread not loaded'
          return (
            <li key={entry.sessionId} className="dshx:flex dshx:min-w-0 dshx:items-center dshx:gap-2">
              <Button
                variant="ghost"
                size="sm"
                className="dshx:min-w-0 dshx:flex-1 dshx:shrink dshx:justify-start"
                onClick={() => services.openThread(entry.sessionId)}
              >
                <MessageSquareIcon aria-hidden />
                <span className="dshx:truncate">{title.length > 0 ? title : 'Untitled thread'}</span>
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="dshx:shrink"
                disabled={unlink.isPending}
                onClick={() => unlink.mutate({ sessionId: entry.sessionId, url: entry.url })}
              >
                <UnlinkIcon aria-hidden /> <span className="dshx:@max-pane-narrow:sr-only">Unlink</span>
              </Button>
            </li>
          )
        })}
      </ul>
      {unlink.isError ? (
        <p className="dshx:text-xs dshx:text-destructive">{errorMessage(unlink.error, 'Could not unlink the thread.')} Retry, or refresh the page.</p>
      ) : null}
    </section>
  )
}

/** Link a pull request by pasting it into one field: "Pull request URL or #42". */
export const LinkPullRequestForm = (props: {
  readonly sessionId: string
  readonly cwd: string | undefined
  readonly onLinked?: (url: string) => void
}): JSX.Element => {
  const services = useViewerServices()
  const { link } = useLinkMutations()
  const [text, setText] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const submit = (event: FormEvent): void => {
    event.preventDefault()
    const target = ViewLogic.parseLinkReference(text)
    if (target === undefined) {
      setProblem('Paste a github.com pull request URL, or a number such as #42.')
      return
    }
    if ('number' in target && (props.cwd === undefined || props.cwd.length === 0)) {
      setProblem('This thread has no folder to find the repository in; paste the full pull request URL instead.')
      return
    }
    setProblem(null)
    const input =
      'url' in target ? { sessionId: props.sessionId, url: target.url } : { sessionId: props.sessionId, number: target.number, cwd: props.cwd ?? '' }
    link.mutate(input, {
      onSuccess: linked => {
        setText('')
        props.onLinked?.(linked.url)
      },
    })
  }
  if (services.links === undefined) return <p className="dshx:text-sm dshx:text-muted-foreground">{UNAVAILABLE}</p>
  const error = problem ?? (link.isError ? `${errorMessage(link.error, 'Could not link the pull request.')}` : null)
  return (
    <form onSubmit={submit} className="dshx:flex dshx:flex-col dshx:gap-1.5" aria-label="Link a pull request">
      <div className="dshx:flex dshx:min-w-0 dshx:gap-2">
        <Input
          aria-label="Pull request URL or number"
          placeholder="Pull request URL or #42"
          value={text}
          onChange={event => setText(event.target.value)}
          className="dshx:min-w-0 dshx:flex-1"
        />
        <Button type="submit" variant="outline" className="dshx:shrink" disabled={link.isPending || text.trim().length === 0}>
          <LinkIcon aria-hidden /> Link
        </Button>
      </div>
      {error === null ? null : (
        <p role="alert" className="dshx:text-xs dshx:text-destructive">
          {error}
        </p>
      )}
    </form>
  )
}

/** A GitHub link that opens in a new browser tab. */
export const ExternalLink = (props: {
  readonly href: string
  readonly className?: string
  readonly children: ReactNode
  readonly label?: string
}): JSX.Element => (
  <a href={props.href} target="_blank" rel="noreferrer" aria-label={props.label} className={cn('dshx:hover:underline', props.className)}>
    {props.children}
  </a>
)

export const OpenOnGitHub = (props: { readonly url: string; readonly compact?: boolean }): JSX.Element => (
  <Button asChild variant="ghost" size="sm" className="dshx:h-7 dshx:shrink dshx:px-2 dshx:text-xs">
    <a href={props.url} target="_blank" rel="noreferrer">
      <ExternalLinkIcon aria-hidden /> <span className={cn(props.compact === true && 'dshx:sr-only')}>GitHub</span>
    </a>
  </Button>
)
