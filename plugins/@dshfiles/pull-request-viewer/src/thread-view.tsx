/**
 * A thread's Pull request view (a thread-panel page beside Changes and Traces): the pull requests the thread links,
 * shown in the same detail as the Pull requests page. With nothing linked it offers the open pull request of the thread's own bookmark or branch, a URL / `#42`
 * field, and the page.
 */
import { LoadError } from '@dshfiles/plugin-ui/components/load-error'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { Skeleton } from '@dshfiles/plugin-ui/components/ui/skeleton'
import { TooltipProvider } from '@dshfiles/plugin-ui/components/ui/tooltip'
import { GitPullRequestIcon, LinkIcon, PlusIcon } from '@dshfiles/plugin-ui/icons'
import { cn } from '@dshfiles/plugin-ui/lib/utils'
import { errorMessage } from '@dshfiles/plugin-ui/query'
import { useState } from 'react'
import { PullRequestDetailPanel } from './detail.js'
import { LinkPullRequestForm } from './link-controls.js'
import { StateGlyph, stateKindOf } from './presentation.js'
import { useBranchPullRequest, useLinkMutations, useThreadLinks } from './queries.js'
import { useViewerServices, type ThreadLink } from './services.js'
import { ViewLogic } from './view-logic.js'

const BranchSuggestion = (props: {
  readonly sessionId: string
  readonly cwd: string | undefined
  readonly onLinked: (url: string) => void
}): JSX.Element | null => {
  const branch = useBranchPullRequest(props.cwd, true)
  const { link } = useLinkMutations()
  if (props.cwd === undefined || branch.isPending) return null
  if (branch.isError)
    return <p className="dshx:text-xs dshx:text-muted-foreground">{errorMessage(branch.error, 'Could not look up this branch’s pull request.')}</p>
  const found = branch.data.pullRequest
  if (found === null) return branch.data.note === null ? null : <p className="dshx:text-xs dshx:text-muted-foreground">{branch.data.note}</p>
  return (
    <div className="dshx:flex dshx:min-w-0 dshx:items-center dshx:gap-2 dshx:rounded-md dshx:border dshx:border-border/60 dshx:px-3 dshx:py-2">
      <StateGlyph kind={stateKindOf(found.state, found.isDraft)} />
      <span className="dshx:flex dshx:min-w-0 dshx:flex-1 dshx:flex-col">
        <span className="dshx:truncate dshx:text-sm">
          <span className="dshx:font-mono! dshx:text-xs dshx:text-muted-foreground">#{String(found.number)}</span> {found.title}
        </span>
        <span className="dshx:truncate dshx:text-xs dshx:text-muted-foreground">Open pull request for {branch.data.branch}</span>
      </span>
      <Button
        size="sm"
        variant="outline"
        className="dshx:shrink"
        disabled={link.isPending}
        aria-label={`Link #${String(found.number)} to this thread`}
        onClick={() => link.mutate({ sessionId: props.sessionId, url: found.url }, { onSuccess: linked => props.onLinked(linked.url) })}
      >
        <LinkIcon aria-hidden /> Link
      </Button>
    </div>
  )
}

const LinkPanel = (props: {
  readonly sessionId: string
  readonly linkedCount: number
  readonly onLinked: (url: string) => void
  readonly onCancel?: () => void
}): JSX.Element => {
  const services = useViewerServices()
  const thread = services.thread(props.sessionId)
  return (
    <div className="dshx:flex dshx:max-w-xl dshx:flex-col dshx:gap-3">
      <div className="dshx:flex dshx:flex-col dshx:gap-1">
        <h2 className="dshx:text-sm dshx:font-semibold">{props.linkedCount === 0 ? 'No pull request linked to this thread' : 'Link another pull request'}</h2>
        <p className="dshx:text-xs dshx:text-muted-foreground">
          Link one to read its description, reviews, checks and diff here. Pull requests created from this thread link themselves.
        </p>
      </div>
      <BranchSuggestion sessionId={props.sessionId} cwd={thread?.cwd} onLinked={props.onLinked} />
      <LinkPullRequestForm sessionId={props.sessionId} cwd={thread?.cwd} onLinked={props.onLinked} />
      <div className="dshx:flex dshx:flex-wrap dshx:gap-2">
        <Button variant="ghost" size="sm" onClick={services.openPage}>
          <GitPullRequestIcon aria-hidden /> Browse your pull requests
        </Button>
        {props.onCancel === undefined ? null : (
          <Button variant="ghost" size="sm" onClick={props.onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </div>
  )
}

const LinkedChips = (props: { readonly links: readonly ThreadLink[]; readonly selected: string; readonly onSelect: (url: string) => void }): JSX.Element => (
  <div role="tablist" aria-label="Linked pull requests" className="dshx:flex dshx:min-w-0 dshx:gap-1 dshx:overflow-x-auto">
    {props.links.map(link => (
      <button
        key={link.url}
        type="button"
        role="tab"
        aria-selected={props.selected === link.url}
        onClick={() => props.onSelect(link.url)}
        className={cn(
          'dshx:inline-flex dshx:shrink-0 dshx:items-center dshx:gap-1.5 dshx:rounded-md dshx:border dshx:border-transparent dshx:px-2 dshx:py-1 dshx:text-xs dshx:hover:bg-accent/60',
          props.selected === link.url && 'dshx:border-border dshx:bg-accent',
        )}
      >
        <StateGlyph kind={stateKindOf(link.state ?? 'OPEN', false)} className="dshx:[&_svg]:size-3.5" />
        <span className="dshx:max-w-48 dshx:truncate">{link.repo}</span>
        <span className="dshx:font-mono! dshx:text-muted-foreground">#{String(link.number)}</span>
      </button>
    ))}
  </div>
)

export const ThreadPullRequestView = (props: { readonly sessionId: string }): JSX.Element => {
  const services = useViewerServices()
  const links = useThreadLinks(props.sessionId)
  const [selected, setSelected] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)

  const body = (): JSX.Element => {
    if (services.links === undefined)
      return (
        <p className="dshx:text-sm dshx:text-muted-foreground">
          Linking a thread to a pull request needs the plugin that links GitHub pull requests to threads, and this profile does not load it. Turn it on in
          Settings › Plugins, or browse your pull requests from the Pull requests page.
        </p>
      )
    if (links.isPending)
      return (
        <div className="dshx:flex dshx:flex-col dshx:gap-2" aria-label="Loading linked pull requests">
          <Skeleton className="dshx:h-5 dshx:w-1/2" />
          <Skeleton className="dshx:h-40 dshx:w-full" />
        </div>
      )
    if (links.isError) return <LoadError subject="This thread’s pull requests" error={links.error} onRetry={() => void links.refetch()} />
    const list = links.data
    const current = list.find(link => link.url === selected) ?? ViewLogic.defaultLink(list)
    if (current === undefined || adding)
      return (
        <LinkPanel
          sessionId={props.sessionId}
          linkedCount={list.length}
          onLinked={url => {
            setSelected(url)
            setAdding(false)
          }}
          {...(list.length > 0 && { onCancel: () => setAdding(false) })}
        />
      )
    return (
      <>
        <div className="dshx:flex dshx:min-w-0 dshx:items-center dshx:gap-2">
          {list.length > 1 ? <LinkedChips links={list} selected={current.url} onSelect={setSelected} /> : null}
          <span className="dshx:flex-1" />
          <Button variant="ghost" size="sm" className="dshx:shrink" onClick={() => setAdding(true)}>
            <PlusIcon aria-hidden /> <span className="dshx:@max-pane-narrow:sr-only">Link another</span>
          </Button>
        </div>
        <PullRequestDetailPanel key={current.url} url={current.url} context={{ kind: 'thread', sessionId: props.sessionId, onBack: undefined }} />
      </>
    )
  }

  return (
    <TooltipProvider>
      <div
        data-thread-pull-request-view={props.sessionId}
        className="dshx-root dshx:@container dshx:flex dshx:h-full dshx:min-h-0 dshx:min-w-0 dshx:flex-col dshx:gap-3 dshx:overflow-y-auto dshx:p-4 dshx:@max-pane-narrow:p-3"
      >
        {body()}
      </div>
    </TooltipProvider>
  )
}
