/**
 * Start thread ▾ in a pull request's header: one row per registered project whose
 * remote holds the branch, each starting a new thread in a new jj workspace or git worktree checked out at the pull
 * request's branch. A project that cannot start says why and what to do instead of disappearing.
 */
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@dshfiles/plugin-ui/components/ui/dropdown-menu'
import { Spinner } from '@dshfiles/plugin-ui/components/ui/spinner'
import { ChevronDownIcon, FolderGit2Icon, GitBranchPlusIcon, RefreshCwIcon } from '@dshfiles/plugin-ui/icons'
import { cn } from '@dshfiles/plugin-ui/lib/utils'
import { errorMessage } from '@dshfiles/plugin-ui/query'
import { useState, type ReactNode } from 'react'
import type { CheckoutTarget } from './model.js'
import { useCheckoutTargets } from './queries.js'

const KIND = { jj: 'jj workspace', git: 'git worktree' } as const satisfies Record<string, string>

/** "New jj workspace", "New git worktree", "New workspace". */
export const workspaceKind = (vcs: string): string => (vcs === 'jj' || vcs === 'git' ? KIND[vcs] : 'workspace')

const Note = (props: { readonly children: ReactNode; readonly tone?: 'muted' | 'warn' }): JSX.Element => (
  <p role="note" className={cn('dshx:max-w-80 dshx:px-2 dshx:py-1.5 dshx:text-xs', props.tone === 'warn' ? 'dshx:text-warning' : 'dshx:text-muted-foreground')}>
    {props.children}
  </p>
)

export const StartThreadMenu = (props: {
  readonly url: string
  readonly headRefName: string
  readonly pending: boolean
  readonly onStart: (target: CheckoutTarget) => void
}): JSX.Element => {
  const [open, setOpen] = useState(false)
  const targets = useCheckoutTargets(props.url, open)
  const available = targets.data?.targets.filter(target => target.available) ?? []
  const unavailable = targets.data?.targets.filter(target => !target.available) ?? []
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          size="sm"
          className="dshx:h-7 dshx:shrink dshx:gap-1 dshx:px-2 dshx:text-xs"
          disabled={props.pending}
          aria-label={props.pending ? 'Starting a thread' : 'Start thread'}
        >
          {props.pending ? <Spinner aria-hidden className="dshx:size-3.5" /> : <GitBranchPlusIcon aria-hidden />}
          <span className="dshx:@max-pane-narrow:sr-only">{props.pending ? 'Starting…' : 'Start thread'}</span>
          <ChevronDownIcon aria-hidden className="dshx:size-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="dshx:w-80 dshx:max-w-[calc(100vw-1rem)]">
        <DropdownMenuLabel className="dshx:text-xs dshx:font-normal dshx:text-muted-foreground">
          New thread on <span className="dshx:font-mono! dshx:text-foreground">{props.headRefName}</span>, in a workspace of its own
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {targets.isPending ? (
          <p className="dshx:flex dshx:items-center dshx:gap-2 dshx:px-2 dshx:py-1.5 dshx:text-xs dshx:text-muted-foreground">
            <Spinner aria-hidden className="dshx:size-3.5" /> Finding the projects that hold this repository…
          </p>
        ) : targets.isError ? (
          <>
            <Note tone="warn">{errorMessage(targets.error, 'Could not list the projects for this pull request.')}</Note>
            <DropdownMenuItem
              onSelect={event => {
                event.preventDefault()
                void targets.refetch()
              }}
            >
              <RefreshCwIcon aria-hidden /> Retry
            </DropdownMenuItem>
          </>
        ) : (
          <>
            {available.map(target => (
              <DropdownMenuItem key={target.projectId} disabled={props.pending} onSelect={() => props.onStart(target)} className="dshx:items-start">
                <FolderGit2Icon aria-hidden className="dshx:mt-0.5" />
                <span className="dshx:flex dshx:min-w-0 dshx:flex-col">
                  <span className="dshx:truncate">{target.title}</span>
                  {/* The base is what the choice is about: it wraps instead of being cut. */}
                  <span className="dshx:text-xs dshx:break-all dshx:text-muted-foreground">
                    New {workspaceKind(target.vcs)} from <span className="dshx:font-mono!">{target.base}</span>
                  </span>
                </span>
              </DropdownMenuItem>
            ))}
            {unavailable.map(target => (
              <div key={target.projectId} className="dshx:flex dshx:items-start dshx:gap-2 dshx:px-2 dshx:py-1.5" data-unavailable-target={target.projectId}>
                <FolderGit2Icon aria-hidden className="dshx:mt-0.5 dshx:size-4 dshx:shrink-0 dshx:text-muted-foreground/60" />
                <span className="dshx:flex dshx:min-w-0 dshx:flex-col">
                  <span className="dshx:truncate dshx:text-sm dshx:text-muted-foreground">{target.title}</span>
                  <span className="dshx:text-xs dshx:text-muted-foreground">{target.reason}</span>
                </span>
              </div>
            ))}
            {targets.data?.note === null || targets.data?.note === undefined ? null : (
              <Note tone={available.length === 0 ? 'muted' : 'warn'}>{targets.data.note}</Note>
            )}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
