import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@dshfiles/plugin-ui/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@dshfiles/plugin-ui/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@dshfiles/plugin-ui/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@dshfiles/plugin-ui/components/ui/tooltip'
import { ChevronDownIcon, LocateFixedIcon, XIcon } from '@dshfiles/plugin-ui/icons'
import { errorMessage } from '@dshfiles/plugin-ui/query'
import { useState } from 'react'
import type { Revision } from './api.js'
import { RevisionGraphModel } from './graph.js'
import { GraphNavigationModel } from './graph-navigation.js'
import type { useGraphNavigation } from './use-graph-navigation.js'
import { TOUCH_HIT_AREA } from './touch-hit-area.js'
import { NO_DESCRIPTION, RevisionWords } from './revision-words.js'
import { MenuCheckGlyph } from '@dshfiles/plugin-ui/components/ui/menu-check'

type Navigation = ReturnType<typeof useGraphNavigation>

interface LandmarkControlsProps {
  readonly navigation: Navigation
  readonly onLocate: (revision: Revision) => void
}

export const LandmarkControls = ({ navigation, onLocate }: LandmarkControlsProps): JSX.Element => (
  <div aria-label="Graph landmarks" className="dshx:flex dshx:min-w-0 dshx:flex-wrap dshx:items-center dshx:gap-1">
    <LocateFixedIcon aria-hidden className="dshx:size-3.5 dshx:shrink-0 dshx:text-muted-foreground" />
    {navigation.landmarks.length === 0 && (
      <span className="dshx:text-xs dshx:text-muted-foreground">{navigation.landmarksQuery.isFetching ? 'Loading landmarks…' : 'Landmarks unavailable'}</span>
    )}
    {navigation.landmarks.map(landmark => {
      const revision = landmark.status === 'resolved' ? landmark.revisions[0] : undefined
      return (
        <Tooltip key={landmark.kind}>
          <TooltipTrigger asChild>
            <Button
              aria-label={`Locate ${landmark.label}`}
              className={TOUCH_HIT_AREA}
              disabled={revision === undefined}
              onClick={() => {
                if (revision !== undefined) onLocate(revision)
              }}
              size="xs"
              type="button"
              variant="ghost"
            >
              {landmark.label}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            {revision === undefined ? `${landmark.label}: ${landmark.status}` : `${landmark.label} · ${revision.shortestChangeId} · ${revision.commitId}`}
          </TooltipContent>
        </Tooltip>
      )
    })}
    {navigation.landmarksQuery.error !== null && (
      <span className="dshx:text-xs dshx:text-destructive" role="status">
        {errorMessage(navigation.landmarksQuery.error, 'Landmarks need an updated DSH. Update DSH and restart it.')}
      </span>
    )}
  </div>
)

interface RelationshipInspectorProps {
  readonly navigation: Navigation
  readonly selected: Revision
  readonly revisions: readonly Revision[]
  readonly onLocate: (revision: Revision) => void
}

interface RevisionTargetComboboxProps {
  readonly revisions: readonly Revision[]
  readonly selectedId: string
  readonly search: string
  readonly onSelect: (commitId: string) => void
  readonly onSearchChange: (search: string) => void
}

const RevisionTargetCombobox = ({ revisions, selectedId, search, onSelect, onSearchChange }: RevisionTargetComboboxProps): JSX.Element => {
  const [open, setOpen] = useState(false)
  const candidates = revisions.filter(revision => RevisionGraphModel.matchesRevisionSearch(revision, search)).slice(0, 50)
  const selectedRevision = revisions.find(revision => revision.commitId === selectedId)
  const selectedDescription = selectedRevision === undefined ? NO_DESCRIPTION : RevisionWords.titleText(selectedRevision)

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <Button
          aria-expanded={open}
          aria-label="Choose revision target"
          aria-valuetext={selectedRevision === undefined ? undefined : `${selectedRevision.shortestChangeId} · ${selectedDescription}`}
          className="dshx:flex-1 dshx:shrink dshx:justify-between dshx:min-w-0"
          role="combobox"
          size="sm"
          type="button"
          variant="outline"
        >
          {selectedRevision === undefined ? (
            <span className="dshx:truncate">Choose revision…</span>
          ) : (
            <span className="dshx:flex dshx:min-w-0 dshx:flex-1 dshx:items-center dshx:gap-2">
              <span className="dshx:shrink-0 dshx:font-mono">{selectedRevision.shortestChangeId}</span>
              <span className="dshx:min-w-0 dshx:truncate">{selectedDescription}</span>
            </span>
          )}
          <ChevronDownIcon aria-hidden className="dshx:size-3.5 dshx:shrink-0 dshx:opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="dshx-root dshx:w-[var(--radix-popover-trigger-width)] dshx:max-w-[calc(100vw-16px)] dshx:p-0">
        <Command shouldFilter={false}>
          <CommandInput autoFocus aria-label="Search loaded revisions" onValueChange={onSearchChange} placeholder="Search loaded revisions…" value={search} />
          <CommandList>
            <CommandEmpty>No matching revisions.</CommandEmpty>
            {candidates.map(revision => (
              <CommandItem
                key={revision.commitId}
                onSelect={() => {
                  onSelect(revision.commitId)
                  setOpen(false)
                }}
                value={revision.commitId}
              >
                <span className="dshx:flex dshx:min-w-0 dshx:flex-1 dshx:items-center dshx:gap-2">
                  <span className="dshx:shrink-0 dshx:font-mono">{revision.shortestChangeId}</span>
                  <span className="dshx:min-w-0 dshx:truncate">{RevisionWords.titleText(revision)}</span>
                </span>
                <span className="dshx:flex dshx:size-4 dshx:shrink-0">{revision.commitId === selectedId ? <MenuCheckGlyph /> : null}</span>
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

export const RelationshipInspector = ({ navigation, selected, revisions, onLocate }: RelationshipInspectorProps): JSX.Element => {
  const [search, setSearch] = useState('')
  const relationship = navigation.relationshipQuery.data
  const subjectLabel = selected.workingCopy ? 'Current' : selected.shortestChangeId
  const target = relationship?.revisions.find(revision => revision.commitId === relationship.targetCommitId)
  const unavailableLandmark =
    navigation.targetKey !== 'revision' && navigation.comparisonTarget !== undefined && navigation.comparisonTarget.status !== 'resolved'
  const unavailableConnection = relationship?.relation === 'same' || relationship?.relation === 'no-common-ancestor'
  return (
    <section
      aria-label="Revision comparison"
      className="dshx:flex dshx:flex-none dshx:flex-col dshx:gap-1 dshx:border-b dshx:bg-muted/20 dshx:px-3 dshx:py-1.5 dshx:text-xs"
    >
      <div className="dshx:flex dshx:min-w-0 dshx:flex-wrap dshx:items-center dshx:gap-1.5">
        <strong className="dshx:font-medium">Compare</strong>
        <Tooltip>
          <TooltipTrigger asChild>
            <span className={selected.workingCopy ? 'dshx:font-medium' : 'dshx:font-mono'}>{subjectLabel}</span>
          </TooltipTrigger>
          <TooltipContent side="bottom">{selected.description}</TooltipContent>
        </Tooltip>
        <span className="dshx:text-muted-foreground">with</span>
        <Select onValueChange={navigation.chooseTarget} value={navigation.targetKey}>
          <SelectTrigger aria-label="Comparison target" className="dshx:w-40 dshx:max-w-full dshx:px-2 dshx:text-xs" size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="dshx-root">
            {navigation.landmarks.map(landmark => (
              <SelectItem disabled={landmark.status !== 'resolved'} key={landmark.kind} value={landmark.kind}>
                {landmark.label}
                {landmark.status === 'resolved' ? '' : ` (${landmark.status})`}
              </SelectItem>
            ))}
            <SelectItem value="revision">Another revision…</SelectItem>
          </SelectContent>
        </Select>
        {target !== undefined && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button aria-label="Locate comparison target" onClick={() => onLocate(target)} size="icon-xs" type="button" variant="ghost">
                <LocateFixedIcon aria-hidden />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">Locate target in graph</TooltipContent>
          </Tooltip>
        )}
        <Button aria-label="Close comparison" onClick={navigation.closeComparison} size="icon-xs" type="button" variant="ghost">
          <XIcon />
        </Button>
      </div>
      {navigation.targetKey === 'revision' && (
        <div className="dshx:flex dshx:min-w-0 dshx:flex-wrap dshx:items-center dshx:gap-1.5">
          <RevisionTargetCombobox
            onSelect={navigation.setCustomTargetId}
            onSearchChange={setSearch}
            revisions={revisions}
            search={search}
            selectedId={navigation.customTargetId}
          />
        </div>
      )}
      {navigation.relationshipQuery.isFetching && (
        <p className="dshx:text-muted-foreground" role="status">
          Reading ancestry…
        </p>
      )}
      {navigation.relationshipQuery.error !== null && (
        <p className="dshx:text-destructive" role="status">
          {errorMessage(navigation.relationshipQuery.error, 'Comparison needs an updated DSH. Update DSH and restart it.')}
        </p>
      )}
      {unavailableLandmark && navigation.relationshipQuery.error === null && (
        <p className="dshx:text-muted-foreground" role="status">
          Target unavailable. Choose a resolved landmark.
        </p>
      )}
      {navigation.targetKey === 'revision' && navigation.customTargetId.length === 0 && (
        <p className="dshx:text-muted-foreground" role="status">
          Choose a revision from loaded history to compare.
        </p>
      )}
      {relationship !== undefined && (
        <>
          <div className="dshx:flex dshx:flex-wrap dshx:items-center dshx:gap-2">
            <div aria-live="polite" className="dshx:flex dshx:flex-wrap dshx:items-center dshx:gap-x-3 dshx:gap-y-1">
              <Tooltip>
                <TooltipTrigger asChild>
                  <strong className="dshx:font-medium">{GraphNavigationModel.relationshipLabel(relationship.relation)}</strong>
                </TooltipTrigger>
                <TooltipContent side="bottom">Exact revision ancestry counts; not a file or patch comparison.</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <span>
                    <strong>{relationship.selectedOnlyCount}</strong> only in {subjectLabel}
                  </span>
                </TooltipTrigger>
                <TooltipContent side="bottom">{`Changes reachable only from ${subjectLabel}`}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <span>
                    <strong>{relationship.targetOnlyCount}</strong> only in {navigation.targetLabel}
                  </span>
                </TooltipTrigger>
                <TooltipContent side="bottom">{`Changes reachable only from ${navigation.targetLabel}`}</TooltipContent>
              </Tooltip>
              <span className="dshx:text-muted-foreground">{relationship.commonAncestorIds.length} shared</span>
            </div>
            <div className="dshx:flex dshx:flex-wrap dshx:gap-1.5">
              <Button disabled={unavailableConnection} onClick={navigation.showConnection} size="xs" type="button" variant="outline">
                Highlight path
              </Button>
              <Button disabled={unavailableConnection} onClick={() => navigation.applyRelationship('connection')} size="xs" type="button" variant="outline">
                Show only path
              </Button>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    disabled={relationship.selectedOnlyCount === 0}
                    onClick={() => navigation.applyRelationship('difference')}
                    size="xs"
                    type="button"
                    variant="outline"
                  >
                    Work since target
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {relationship.selectedOnlyCount === 0 ? 'No changes exist only on this side.' : 'Show changes on this side that are not in the target.'}
                </TooltipContent>
              </Tooltip>
            </div>
          </div>
          {relationship.truncated && (
            <p className="dshx:text-warning" role="status">
              View limited to bounded history; ancestry counts remain exact.
            </p>
          )}
        </>
      )}
    </section>
  )
}

interface GraphViewStatusProps {
  readonly navigation: Navigation
  readonly filters: readonly { readonly label: string; readonly clear: () => void }[]
  readonly onReset: () => void
}

export const GraphViewStatus = ({ navigation, filters, onReset }: GraphViewStatusProps): JSX.Element | null => {
  const active = navigation.view !== null || navigation.hidden.length > 0 || navigation.revealed.length > 0 || navigation.lens !== null || filters.length > 0
  if (!active && !navigation.notice && !navigation.slicePending) return null
  return (
    <div aria-label="Graph view status" className="dshx:flex dshx:flex-none dshx:flex-col dshx:gap-1 dshx:border-b dshx:px-3 dshx:py-1.5 dshx:text-xs">
      {active && (
        <div className="dshx:flex dshx:flex-wrap dshx:items-center dshx:gap-1">
          <span className="dshx:mr-1 dshx:text-muted-foreground">View:</span>
          {navigation.view !== null && (
            <FilterChip label={`${navigation.view.label}${navigation.view.truncated ? ' (limited)' : ''}`} onClear={navigation.clearView} />
          )}
          {navigation.lens !== null && <FilterChip label="Connection highlighted" onClear={navigation.clearLens} />}
          {navigation.hidden.map(history => (
            <FilterChip
              key={history.commitId}
              label={`Hidden: ${history.label}${history.truncated ? ' (limited)' : ''}`}
              onClear={() => navigation.removeHidden(history.commitId)}
            />
          ))}
          {navigation.revealed.length > 0 && <FilterChip label={`${navigation.revealed.length} temporarily revealed`} onClear={navigation.clearRevealed} />}
          {filters.map(filter => (
            <FilterChip key={filter.label} label={filter.label} onClear={filter.clear} />
          ))}
          <Button className="dshx:ml-auto" onClick={onReset} size="xs" type="button" variant="outline">
            Show all
          </Button>
        </div>
      )}
      {navigation.slicePending && <p role="status">Reading graph view…</p>}
      {navigation.notice && (
        <div className="dshx:flex dshx:items-center dshx:gap-2">
          <p className="dshx:min-w-0 dshx:flex-1 dshx:text-muted-foreground" role="status">
            {navigation.notice}
          </p>
          {navigation.hidden.length > 0 && (
            <Button
              onClick={() => {
                const latest = navigation.hidden.at(-1)
                if (latest !== undefined) navigation.removeHidden(latest.commitId)
                navigation.clearNotice()
              }}
              size="xs"
              type="button"
              variant="ghost"
            >
              Undo hide
            </Button>
          )}
          <Button aria-label="Dismiss graph notice" onClick={() => navigation.clearNotice()} size="icon-xs" type="button" variant="ghost">
            <XIcon />
          </Button>
        </div>
      )}
    </div>
  )
}

const FilterChip = ({ label, onClear }: { readonly label: string; readonly onClear: () => void }): JSX.Element => (
  <Button aria-label={`Remove ${label}`} className="dshx:max-w-full dshx:min-w-0" onClick={onClear} size="xs" type="button" variant="secondary">
    <span className="dshx:truncate">{label}</span>
    <XIcon aria-hidden className="dshx:size-3" />
  </Button>
)
