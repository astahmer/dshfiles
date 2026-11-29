import { useWorkbenchScopeKey } from '@dshfiles/workbench/panel-occurrence'
import { ArrowLeftIcon, ArrowRightIcon, Columns3Icon, LinkIcon, MessageSquareIcon, PlusIcon, RotateCcwIcon } from '@dshfiles/plugin-ui/icons'
import { RollingNumber } from '@dshfiles/plugin-ui/components/motion/text'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@dshfiles/plugin-ui/components/ui/dropdown-menu'
import { cn } from '@dshfiles/plugin-ui/lib/utils'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'

import type { BacklogSummaryView } from './api.js'
import type { BacklogStatus } from './item.js'
import { BacklogInlineTitle, useBacklogInlineRename } from './item-inline-title.js'
import { imageTitleFallback } from './image-title.js'
import { ItemGlyphs } from './item-glyphs.js'
import { BacklogText } from './item-text.js'
import { WorkGlyphs } from './work-glyphs.js'
import { ItemPickers } from './item-pickers.js'
import { BacklogItemMenu } from './item-actions-menu.js'
import { BoardScrollAnchors, type BoardColumnScrollAnchor } from './board-scroll-anchor.js'
import { BacklogSelection } from './selection.js'
import { startThreadItemOf, type StartThreadItem } from './start-thread.js'
import { useBacklogActions } from './use-backlog-actions.js'
import { itemTransitionName } from './view-transition.js'
import { StatusGlyph } from '@dshfiles/plugin-ui/components/work-status'
import { BacklogReference } from './backlog-reference.js'
import { BacklogMentionHandle } from './backlog-mention-handle.js'
import { boardColumnsFor, boardStatuses } from './panel-preferences.js'
import { BOARD_LAYOUT, isDefaultBoardColumns } from './board-layout.js'

const rankIn = (order: readonly BacklogStatus[], status: BacklogStatus): number => {
  const index = order.indexOf(status)
  return index === -1 ? order.length : index
}
/** Cards mounted per column before scrolling near the end reveals another batch. */
const COLUMN_PAGE = 30

type Drag = {
  readonly ids: readonly number[]
  readonly id: number
  readonly x: number
  readonly y: number
  readonly offsetX: number
  readonly offsetY: number
  readonly width: number
}

/** The card's state line, as the video's footer: what it is doing now, not its metadata. */
export const StateLine = (props: { readonly item: BacklogSummaryView }): JSX.Element => {
  const item = props.item
  if (item.attention !== 'none') return <ItemGlyphs.AttentionBadge attention={item.attention} />
  if (item.status === 'doing')
    return (
      <span className="dshx:flex dshx:items-center dshx:gap-1.5 dshx:text-2xs dshx:text-muted-foreground">
        <StatusGlyph status="working" decorative className="dshx:size-3" />
        {ItemGlyphs.ago(item.lastActivityAt)}
      </span>
    )
  if (item.status === 'done')
    return (
      <span className="dshx:flex dshx:items-center dshx:gap-1.5 dshx:text-2xs dshx:text-muted-foreground">
        <StatusGlyph status="done" decorative className="dshx:size-3" /> Done {ItemGlyphs.ago(item.lastActivityAt)}
      </span>
    )
  return <span className="dshx:text-2xs dshx:text-muted-foreground">{ItemGlyphs.ago(item.lastActivityAt)}</span>
}

const CardFace = (props: {
  readonly item: BacklogSummaryView
  readonly onPickStatus?: (status: BacklogStatus) => void
  readonly renaming?: boolean
  readonly onRenameDone?: () => void
}): JSX.Element => {
  const item = props.item
  const run = WorkGlyphs.useRunState(item)
  return (
    <>
      <div className="dshx:flex dshx:items-start dshx:gap-2">
        {item.priority === 'none' ? null : (
          <span className="dshx:mt-0.5" aria-label={WorkGlyphs.priorityLabels[item.priority]}>
            <WorkGlyphs.PriorityIcon priority={item.priority} />
          </span>
        )}
        {item.kind === 'task' ? null : (
          <span className="dshx:mt-0.5">
            <ItemGlyphs.KindIcon kind={item.kind} />
          </span>
        )}
        {props.renaming === true && props.onRenameDone !== undefined ? (
          <BacklogInlineTitle
            id={item.id}
            value={item.title}
            cancel={props.onRenameDone}
            className="dshx:h-6 dshx:min-w-0 dshx:flex-1 dshx:border-0 dshx:bg-transparent dshx:p-0 dshx:text-sm dshx:font-medium dshx:shadow-none dshx:focus-visible:ring-1"
          />
        ) : (
          <BacklogText
            text={imageTitleFallback(item.title)}
            className="dshx:line-clamp-2 dshx:min-w-0 dshx:flex-1 dshx:text-sm dshx:leading-snug dshx:font-medium dshx:text-foreground dshx:[&>div]:line-clamp-2 dshx:[&>div]:text-sm! dshx:[&>div]:leading-snug! dshx:[&>div]:font-medium! dshx:[&>div]:text-foreground! dshx:[&>div>p]:my-0"
          />
        )}
        {props.onPickStatus === undefined ? null : (
          <span
            className="dshx:-mt-1 dshx:-mr-1.5 dshx:opacity-0 dshx:transition-opacity dshx:group-hover/card:opacity-100"
            onPointerDown={event => event.stopPropagation()}
          >
            <ItemPickers.Status
              itemLabel={BacklogReference.labelOf(item)}
              status={item.status}
              stale={ItemGlyphs.isStale(item.freshness)}
              onPick={props.onPickStatus}
            />
          </span>
        )}
      </div>
      {item.preview === '' ? null : (
        <BacklogText
          text={item.preview}
          className="dshx:line-clamp-2 dshx:text-xs dshx:leading-relaxed dshx:text-muted-foreground dshx:[&>div]:line-clamp-2 dshx:[&>div]:text-xs! dshx:[&>div]:leading-relaxed! dshx:[&>div]:text-muted-foreground! dshx:[&>div>p]:my-0"
        />
      )}
      <div className="dshx:flex dshx:items-center dshx:gap-2">
        <StateLine item={item} />
        <WorkGlyphs.ProgressBadge progress={item.children} />
        <WorkGlyphs.CriteriaBadge progress={item.criteriaProgress} />
        <WorkGlyphs.DueChip due={item.due} overdue={item.overdue} compact />
        <WorkGlyphs.GatesBadge gates={item.gates} />
        <WorkGlyphs.BlockedBadge blockedBy={item.blockedBy} />
        <WorkGlyphs.ClaimChip lease={item.lease} compact />
        <WorkGlyphs.RunStateChip run={run} compact />
        <span className="dshx:ml-auto dshx:flex dshx:items-center dshx:gap-2 dshx:text-2xs dshx:text-muted-foreground">
          {item.project === null ? null : <ItemGlyphs.ProjectLabel project={item.project} className="dshx:max-w-24" />}
          {item.links.length === 0 ? null : (
            <span className="dshx:flex dshx:items-center dshx:gap-0.5">
              <LinkIcon aria-hidden className="dshx:size-3" />
              {item.links.length}
            </span>
          )}
          {item.activity.comments === 0 ? null : (
            <span className="dshx:flex dshx:items-center dshx:gap-0.5">
              <MessageSquareIcon aria-hidden className="dshx:size-3" />
              {item.activity.comments}
            </span>
          )}
          {/* The card moves between columns on pointer drag; the label starts a mention drag instead. */}
          <span onPointerDown={event => event.stopPropagation()}>
            <BacklogMentionHandle item={item} />
          </span>
        </span>
      </div>
    </>
  )
}

/** A bordered card declares its depth once: border, no shadow, the card radius. */
export const cardClass =
  'dshx:group/card dshx:flex dshx:flex-col dshx:gap-2 dshx:rounded-lg dshx:border dshx:bg-card dshx:p-3 dshx:transition-[border-color,opacity] dshx:duration-150 dshx:select-none'

const BoardCard = (props: {
  readonly item: BacklogSummaryView
  readonly openId: number | null
  readonly cursor: boolean
  readonly open: (id: number) => void
  readonly startDrag: (event: ReactPointerEvent<HTMLElement>, item: BacklogSummaryView, open: () => void, shiftKey: boolean, additive: boolean) => void
  readonly pickStatus: (id: number, status: BacklogStatus) => void
  readonly startThread: (items: readonly StartThreadItem[]) => void
  readonly projectPaths: readonly string[]
  readonly dragging: boolean
  readonly triageOff: boolean
  readonly selected: boolean
  readonly selectWithModifiers: (id: number, shiftKey: boolean, additive: boolean) => void
  readonly selection?: readonly StartThreadItem[] | undefined
  readonly clearSelection: () => void
}): JSX.Element => {
  const actions = useBacklogActions()
  const item = props.item
  const rename = useBacklogInlineRename(() => props.open(item.id))
  return (
    <BacklogItemMenu
      item={item}
      projectPaths={props.projectPaths}
      update={input => actions.update.mutate(input)}
      triage={id => actions.triage.mutate(id)}
      triageOff={props.triageOff}
      startThread={props.startThread}
      selection={props.selection}
      clearSelection={props.clearSelection}
      openItem={props.open}
    >
      <article
        tabIndex={-1}
        data-backlog-card-id={item.id}
        aria-label={`Card ${BacklogReference.labelOf(item)}`}
        aria-selected={props.selected}
        onPointerDown={event => props.startDrag(event, item, rename.openSoon, event.shiftKey, event.metaKey || event.ctrlKey)}
        onDoubleClick={rename.renameOnDoubleClick}
        style={{ viewTransitionName: itemTransitionName('card', item.id) }}
        className={cn(
          cardClass,
          'dshx:cursor-grab dshx:hover:border-input dshx:outline-none dshx:focus-visible:ring-2 dshx:focus-visible:ring-info/50',
          item.id === props.openId || props.selected
            ? 'dshx:border-info/60 dshx:ring-1 dshx:ring-info/25'
            : props.cursor
              ? 'dshx:border-info/50 dshx:ring-1 dshx:ring-info/15'
              : 'dshx:border-border',
          props.dragging && 'dshx:opacity-30',
        )}
      >
        <CardFace item={item} renaming={rename.renaming} onRenameDone={rename.endRename} onPickStatus={status => props.pickStatus(item.id, status)} />
      </article>
    </BacklogItemMenu>
  )
}

/**
 * Columns by status. A click opens the item's detail beside the board; dragging moves it, and the View Transition
 * lets it glide into the new column. Every column is a drop target.
 */
export const BoardView = (props: {
  readonly panelId?: string | undefined
  readonly items: readonly BacklogSummaryView[]
  readonly openId: number | null
  readonly cursorId: number | null
  readonly open: (id: number) => void
  readonly captureInto: (status: BacklogStatus) => void
  readonly startThread: (items: readonly StartThreadItem[]) => void
  readonly projectPaths: readonly string[]
  readonly triageOff: boolean
}): JSX.Element => {
  const actions = useBacklogActions()
  const scopeKey = useWorkbenchScopeKey()
  const boardColumns = useMemo(() => boardColumnsFor(props.panelId, scopeKey), [props.panelId, scopeKey])
  const columnPreferences = boardColumns.useValue()
  const orderedStatuses = useMemo(
    // A status missing from a stored order (an older value) sorts last instead of first.
    () => [...boardStatuses].sort((left, right) => rankIn(columnPreferences.order, left) - rankIn(columnPreferences.order, right)),
    [columnPreferences.order],
  )
  const visibleStatuses = useMemo(
    () => orderedStatuses.filter(status => !columnPreferences.hidden.includes(status)),
    [orderedStatuses, columnPreferences.hidden],
  )
  const updateColumns = (patch: { readonly order?: readonly BacklogStatus[]; readonly hidden?: readonly BacklogStatus[] }): void => {
    boardColumns.set({ ...columnPreferences, ...patch })
  }
  const moveColumn = (status: BacklogStatus, direction: -1 | 1): void => {
    const order = [...orderedStatuses]
    const index = order.indexOf(status)
    const nextIndex = index + direction
    if (index < 0 || nextIndex < 0 || nextIndex >= order.length) return
    order.splice(index, 1)
    order.splice(nextIndex, 0, status)
    updateColumns({ order })
  }
  const [drag, setDrag] = useState<Drag | null>(null)
  const [over, setOver] = useState<BacklogStatus | null>(null)
  const dragCleanup = useRef<(() => void) | null>(null)
  useEffect(() => () => dragCleanup.current?.(), [])
  const [pages, setPages] = useState<Partial<Record<BacklogStatus, number>>>({})
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set())
  const selectionAnchor = useRef<number | null>(null)
  const boardRoot = useRef<HTMLDivElement>(null)
  const scrollAnchors = useRef<BoardColumnScrollAnchor[]>([])
  useLayoutEffect(() => {
    const root = boardRoot.current
    if (root === null) return
    BoardScrollAnchors.restore(root, scrollAnchors.current)
    scrollAnchors.current = BoardScrollAnchors.capture(root)
  }, [props.items])
  const orderedItems = useMemo(
    () =>
      visibleStatuses.flatMap(status =>
        props.items
          .filter(item => item.status === status)
          .sort((left, right) => right.lastActivityAt - left.lastActivityAt)
          .slice(0, (pages[status] ?? 1) * COLUMN_PAGE),
      ),
    [props.items, pages, visibleStatuses],
  )
  const orderedIds = useMemo(() => orderedItems.map(item => item.id), [orderedItems])
  const selectedItems = useMemo(() => orderedItems.filter(item => selected.has(item.id)).map(startThreadItemOf), [orderedItems, selected])
  useEffect(() => {
    const availableIds = new Set(orderedIds)
    setSelected(current => {
      const next = new Set([...current].filter(id => availableIds.has(id)))
      return next.size === current.size ? current : next
    })
    if (selectionAnchor.current !== null && !availableIds.has(selectionAnchor.current)) selectionAnchor.current = null
  }, [orderedIds])
  const dragged = drag === null ? undefined : props.items.find(item => item.id === drag.id)

  const selectWithModifiers = (id: number, shiftKey: boolean, additive: boolean): void => {
    const visibleOpenId = props.openId !== null && orderedIds.includes(props.openId) ? props.openId : null
    const base = BacklogSelection.seed(selected, visibleOpenId)
    if (shiftKey) {
      setSelected(BacklogSelection.extend(base, orderedIds, selectionAnchor.current ?? visibleOpenId ?? id, id))
      return
    }
    if (additive) {
      selectionAnchor.current = id
      setSelected(BacklogSelection.toggle(base, id))
    }
  }

  const clearSelection = (): void => {
    setSelected(new Set())
    selectionAnchor.current = null
  }

  const move = (id: number, status: BacklogStatus): void => {
    actions.patch({ id, status })
    actions.update.mutate({ id, status })
  }

  const columnAt = (x: number, y: number): BacklogStatus | null => {
    const value = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-backlog-column]')?.dataset['backlogColumn']
    return boardStatuses.find(status => status === value) ?? null
  }

  const startDrag = (event: ReactPointerEvent<HTMLElement>, item: BacklogSummaryView, open: () => void, shiftKey: boolean, additive: boolean): void => {
    if (event.button !== 0 || (event.target instanceof HTMLElement && event.target.closest('button') !== null)) return
    dragCleanup.current?.()
    const card = event.currentTarget.getBoundingClientRect()
    const origin = { x: event.clientX, y: event.clientY }
    const draggedItems = selected.has(item.id) ? orderedItems.filter(candidate => selected.has(candidate.id)) : [item]
    const draggedIds = draggedItems.map(candidate => candidate.id)
    let started = false
    const onMove = (moveEvent: PointerEvent): void => {
      if (!started && Math.hypot(moveEvent.clientX - origin.x, moveEvent.clientY - origin.y) < 4) return
      started = true
      setDrag({
        ids: draggedIds,
        id: item.id,
        x: moveEvent.clientX,
        y: moveEvent.clientY,
        offsetX: origin.x - card.left,
        offsetY: origin.y - card.top,
        width: card.width,
      })
      setOver(columnAt(moveEvent.clientX, moveEvent.clientY))
    }
    const cancel = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', cancel)
      dragCleanup.current = null
      setDrag(null)
      setOver(null)
    }
    const onUp = (upEvent: PointerEvent): void => {
      cancel()
      if (!started) {
        if (shiftKey || additive) selectWithModifiers(item.id, shiftKey, additive)
        else {
          clearSelection()
          open()
        }
        return
      }
      const target = columnAt(upEvent.clientX, upEvent.clientY)
      if (target === null) return
      const moved = draggedItems.filter(candidate => candidate.status !== target)
      for (const candidate of moved) actions.patch({ id: candidate.id, status: target })
      for (const candidate of moved) actions.update.mutate({ id: candidate.id, status: target })
    }
    dragCleanup.current = cancel
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', cancel)
  }

  return (
    <div
      ref={boardRoot}
      data-backlog-board
      className={cn(
        'dshx:@container dshx:flex dshx:h-full dshx:min-h-0 dshx:flex-col dshx:gap-2 dshx:overflow-x-hidden dshx:px-4 dshx:py-3',
        drag !== null && 'dshx:cursor-grabbing',
      )}
    >
      <div className="dshx:flex dshx:shrink-0 dshx:justify-end">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-xs" aria-label="Configure board columns" className="dshx:text-muted-foreground">
              <Columns3Icon aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="dshx:w-72">
            <DropdownMenuLabel className="dshx:flex dshx:items-center dshx:justify-between dshx:gap-2">
              Board columns
              {/* The arrows' column says what they do: the order the board shows, left to right. */}
              <span className="dshx:text-xs dshx:font-normal dshx:text-muted-foreground">Order</span>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            {orderedStatuses.map((columnStatus, index) => {
              const shown = !columnPreferences.hidden.includes(columnStatus)
              return (
                <div key={columnStatus} className="dshx:flex dshx:items-center dshx:gap-0.5 dshx:pr-1">
                  <DropdownMenuCheckboxItem
                    checked={shown}
                    // The last shown column stays: a board with no columns has nowhere to drop a card.
                    disabled={shown && visibleStatuses.length === 1}
                    onSelect={event => event.preventDefault()}
                    onCheckedChange={checked =>
                      updateColumns({
                        hidden: checked ? columnPreferences.hidden.filter(hidden => hidden !== columnStatus) : [...columnPreferences.hidden, columnStatus],
                      })
                    }
                    className={BOARD_LAYOUT.columnToggle}
                  >
                    {ItemGlyphs.statusLabels[columnStatus]}
                  </DropdownMenuCheckboxItem>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className={BOARD_LAYOUT.moveButton}
                    aria-label={`Move ${ItemGlyphs.statusLabels[columnStatus]} left`}
                    disabled={index === 0}
                    onClick={() => moveColumn(columnStatus, -1)}
                  >
                    <ArrowLeftIcon aria-hidden />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className={BOARD_LAYOUT.moveButton}
                    aria-label={`Move ${ItemGlyphs.statusLabels[columnStatus]} right`}
                    disabled={index === orderedStatuses.length - 1}
                    onClick={() => moveColumn(columnStatus, 1)}
                  >
                    <ArrowRightIcon aria-hidden />
                  </Button>
                </div>
              )
            })}
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={isDefaultBoardColumns(columnPreferences)} onSelect={() => updateColumns({ order: [...boardStatuses], hidden: [] })}>
              <RotateCcwIcon aria-hidden />
              Reset columns
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div data-backlog-columns className={cn('dshx:flex dshx:min-h-0 dshx:flex-1 dshx:gap-3 dshx:overflow-x-hidden', BOARD_LAYOUT.columns)}>
        {visibleStatuses.map(status => {
          const column = props.items.filter(item => item.status === status).sort((left, right) => right.lastActivityAt - left.lastActivityAt)
          const target = over === status && drag !== null && props.items.some(item => drag.ids.includes(item.id) && item.status !== status)
          return (
            <section
              key={status}
              data-backlog-column={status}
              aria-label={`${ItemGlyphs.statusLabels[status]} column`}
              className={cn(
                'dshx:flex dshx:min-h-0 dshx:min-w-0 dshx:flex-1 dshx:flex-col dshx:rounded-lg dshx:p-1.5 dshx:transition-[background-color,box-shadow] dshx:duration-150',
                BOARD_LAYOUT.column,
                target ? 'dshx:bg-info/10 dshx:ring-1 dshx:ring-info/40' : 'dshx:bg-muted/45',
              )}
            >
              <header className="dshx:flex dshx:h-8 dshx:shrink-0 dshx:items-center dshx:gap-2 dshx:px-2">
                <span className="dshx:flex dshx:shrink-0">
                  <ItemGlyphs.StatusIcon status={status} />
                </span>
                <h3 className="dshx:min-w-0 dshx:truncate dshx:text-sm dshx:font-semibold dshx:text-foreground">{ItemGlyphs.statusLabels[status]}</h3>
                {/* A zero is not drawn; the empty column stays a drop target. */}
                {column.length === 0 ? null : <RollingNumber value={column.length} className="dshx:text-xs dshx:text-muted-foreground dshx:tabular-nums" />}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Add to ${ItemGlyphs.statusLabels[status]}`}
                  onClick={() => props.captureInto(status)}
                  className="dshx:ml-auto dshx:shrink-0 dshx:text-muted-foreground dshx:pointer-coarse:size-11"
                >
                  <PlusIcon />
                </Button>
              </header>
              <div
                data-backlog-column-scroll
                className="dshx:flex dshx:min-h-16 dshx:flex-1 dshx:flex-col dshx:gap-1.5 dshx:overflow-y-auto dshx:p-0.5"
                onScroll={event => {
                  const element = event.currentTarget
                  const root = boardRoot.current
                  if (root !== null) scrollAnchors.current = BoardScrollAnchors.capture(root)
                  if (element.scrollHeight - element.scrollTop - element.clientHeight > 240) return
                  setPages(current => {
                    const page = current[status] ?? 1
                    if (column.length <= page * COLUMN_PAGE) return current
                    return { ...current, [status]: page + 1 }
                  })
                }}
              >
                {column.slice(0, (pages[status] ?? 1) * COLUMN_PAGE).map(item => (
                  <BoardCard
                    key={item.id}
                    item={item}
                    openId={props.openId}
                    cursor={item.id === props.cursorId}
                    open={props.open}
                    startDrag={startDrag}
                    pickStatus={move}
                    startThread={props.startThread}
                    projectPaths={props.projectPaths}
                    dragging={drag?.ids.includes(item.id) ?? false}
                    triageOff={props.triageOff}
                    selected={selected.has(item.id)}
                    selectWithModifiers={selectWithModifiers}
                    selection={selected.has(item.id) ? selectedItems : undefined}
                    clearSelection={clearSelection}
                  />
                ))}
              </div>
            </section>
          )
        })}
      </div>
      {drag === null || dragged === undefined ? null : (
        <article
          aria-hidden
          style={{ left: drag.x - drag.offsetX, top: drag.y - drag.offsetY, width: drag.width }}
          className={cn(cardClass, 'dshx:pointer-events-none dshx:fixed dshx:z-[1100] dshx:rotate-[1.5deg] dshx:border-input dshx:shadow-xl')}
        >
          {drag.ids.length > 1 ? <span role="status">Moving {drag.ids.length} items</span> : null}
          <CardFace item={dragged} />
        </article>
      )}
    </div>
  )
}
