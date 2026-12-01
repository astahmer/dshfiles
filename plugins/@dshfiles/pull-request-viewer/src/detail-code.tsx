/**
 * The Code tab: the pull request's diff in the kit's `PatchView` (`@pierre/diffs`), stacked or split, with the
 * changed files beside it to jump between.
 */
import { DiffStat } from '@dshfiles/plugin-ui/components/diff-stat'
import { LoadError } from '@dshfiles/plugin-ui/components/load-error'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { Skeleton } from '@dshfiles/plugin-ui/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@dshfiles/plugin-ui/components/ui/toggle-group'
import { PatchView } from '@dshfiles/plugin-ui/diff'
import { PanelRightCloseIcon, PanelRightOpenIcon } from '@dshfiles/plugin-ui/icons'
import { cn } from '@dshfiles/plugin-ui/lib/utils'
import { useState } from 'react'
import { ExternalLink } from './link-controls.js'
import type { ChangedFile, PullRequestDetail } from './model.js'
import { plural } from './presentation.js'
import { useFiles } from './queries.js'

const STATUS_MARK = {
  added: { mark: 'A', tone: 'dshx:text-success' },
  removed: { mark: 'D', tone: 'dshx:text-destructive' },
  modified: { mark: 'M', tone: 'dshx:text-warning' },
  renamed: { mark: 'R', tone: 'dshx:text-info' },
  copied: { mark: 'C', tone: 'dshx:text-info' },
  changed: { mark: 'M', tone: 'dshx:text-warning' },
  unchanged: { mark: '·', tone: 'dshx:text-muted-foreground' },
} satisfies Record<ChangedFile['status'], { readonly mark: string; readonly tone: string }>

const FileList = (props: {
  readonly files: readonly ChangedFile[]
  readonly focused: string | null
  readonly onFocus: (path: string) => void
}): JSX.Element => (
  <nav
    aria-label="Changed files"
    className="dshx:flex dshx:h-full dshx:min-h-0 dshx:flex-col dshx:overflow-y-auto dshx:border-l dshx:border-border/60 dshx:pl-2 dshx:@max-pane-compact:border-l-0 dshx:@max-pane-compact:pl-0"
  >
    <ul className="dshx:flex dshx:flex-col">
      {props.files.map(file => {
        const name = file.path.split('/').at(-1) ?? file.path
        const folder = file.path.slice(0, Math.max(0, file.path.length - name.length - 1))
        const mark = STATUS_MARK[file.status]
        return (
          <li key={file.path}>
            <button
              type="button"
              aria-current={props.focused === file.path ? 'true' : undefined}
              onClick={() => props.onFocus(file.path)}
              className={cn(
                'dshx:flex dshx:w-full dshx:min-w-0 dshx:items-center dshx:gap-1.5 dshx:rounded-md dshx:px-1.5 dshx:py-1 dshx:text-left dshx:text-xs dshx:hover:bg-accent/60',
                props.focused === file.path && 'dshx:bg-accent',
              )}
            >
              <span aria-hidden className={cn('dshx:w-3 dshx:shrink-0 dshx:font-mono! dshx:text-[0.625rem] dshx:font-semibold', mark.tone)}>
                {mark.mark}
              </span>
              <span className="dshx:min-w-0 dshx:flex-1 dshx:truncate">
                {name}
                {folder.length === 0 ? null : <span className="dshx:ml-1 dshx:text-muted-foreground">{folder}</span>}
              </span>
              <DiffStat added={file.additions} removed={file.deletions} className="dshx:shrink-0 dshx:text-[0.625rem]" />
            </button>
          </li>
        )
      })}
    </ul>
  </nav>
)

export const CodeTab = (props: { readonly detail: PullRequestDetail }): JSX.Element => {
  const files = useFiles(props.detail.url, true)
  const [layout, setLayout] = useState<'unified' | 'split'>('unified')
  const [showFiles, setShowFiles] = useState(true)
  const [focused, setFocused] = useState<string | null>(null)
  if (files.isPending) return <Skeleton className="dshx:h-64 dshx:w-full" />
  if (files.isError)
    return (
      <LoadError
        subject="The diff"
        error={files.error}
        onRetry={() => void files.refetch()}
        actions={
          <Button asChild variant="outline" size="sm">
            <a href={`${props.detail.url}/files`} target="_blank" rel="noreferrer">
              Open on GitHub
            </a>
          </Button>
        }
      />
    )
  const data = files.data
  return (
    <div className="dshx:flex dshx:min-h-0 dshx:flex-1 dshx:flex-col dshx:gap-2">
      <div className="dshx:flex dshx:min-w-0 dshx:flex-wrap dshx:items-center dshx:gap-2 dshx:text-xs dshx:text-muted-foreground">
        <span>{plural(data.files.length, 'file')}</span>
        <DiffStat added={props.detail.additions} removed={props.detail.deletions} />
        <span className="dshx:flex-1" />
        <ToggleGroup
          type="single"
          size="sm"
          variant="outline"
          aria-label="Diff layout"
          value={layout}
          onValueChange={value => {
            if (value === 'unified' || value === 'split') setLayout(value)
          }}
        >
          <ToggleGroupItem value="unified">Stacked</ToggleGroupItem>
          <ToggleGroupItem value="split">Split</ToggleGroupItem>
        </ToggleGroup>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-pressed={showFiles}
          aria-label={showFiles ? 'Hide file list' : 'Show file list'}
          onClick={() => setShowFiles(!showFiles)}
        >
          {showFiles ? <PanelRightCloseIcon aria-hidden /> : <PanelRightOpenIcon aria-hidden />}
        </Button>
      </div>
      {data.truncated ? (
        <p className="dshx:text-xs dshx:text-muted-foreground">
          More files changed than this view reads; see the rest on <ExternalLink href={`${props.detail.url}/files`}>GitHub</ExternalLink>.
        </p>
      ) : null}
      <div
        className={cn(
          'dshx:grid dshx:min-h-0 dshx:flex-1 dshx:gap-2',
          showFiles ? 'dshx:grid-cols-[1fr_15rem] dshx:@max-pane-compact:grid-cols-1 dshx:@max-pane-compact:grid-rows-[auto_1fr]' : 'dshx:grid-cols-1',
        )}
      >
        <PatchView
          patch={data.patch}
          layout={layout}
          focusPath={focused}
          className="dshx:h-full dshx:min-h-80 dshx:rounded-md dshx:border dshx:border-border/60"
          empty={<p className="dshx:text-sm dshx:text-muted-foreground">No file changes.</p>}
        />
        {showFiles ? (
          // Beside the diff on a wide pane; above it, in a short scrolling box, when the pane is narrower than 42rem.
          <div className="dshx:min-h-0 dshx:@max-pane-compact:order-first dshx:@max-pane-compact:max-h-40">
            <FileList files={data.files} focused={focused} onFocus={setFocused} />
          </div>
        ) : null}
      </div>
    </div>
  )
}
