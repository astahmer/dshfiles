import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@dshfiles/plugin-ui/components/ui/context-menu'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@dshfiles/plugin-ui/components/ui/dropdown-menu'
import { InlineTitleEditor } from '@dshfiles/plugin-ui/components/ui/inline-title-editor'
import { ProjectMark } from '@dshfiles/plugin-ui/components/ui/project-mark'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@dshfiles/plugin-ui/components/ui/tooltip'
import { ChevronDownIcon, PinIcon } from '@dshfiles/plugin-ui/icons'
import type { WorkStatus } from '@dshfiles/plugin-ui/components/work-status'
import { cn } from '@dshfiles/plugin-ui/lib/utils'
import { ThreadMentionDrag } from '@dshfiles/thread-sidebar/thread-mention'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import type { MainTabsTranslate } from './locales.js'
import { ASIDE_DROP_ATTRIBUTE, asideDropColumn } from './aside-drop.js'
import { requestPanelAside } from './panel-aside.js'
import { requestThreadAside } from './thread-aside.js'
import { revealTabInStrip } from './strip-scroll.js'
import { CompassGlyph } from './start-page.js'
import { TabMenuItems } from './tab-menu-items.js'
import type { TabsEvent } from './tabs-machine.js'

export type { TabView, TabStatus } from '@dshfiles/workbench/tabs'
import {
  DEFAULT_CLOSE_BUTTON_POSITION,
  TabProjectMark,
  type CloseButtonPosition,
  type TabProjectChip,
  type TabView,
  type TabStatus,
} from '@dshfiles/workbench/tabs'
import { TabComposeGlyph, TabDestinationGlyph, TabIdleGlyph, TabStatusGlyph } from '@dshfiles/workbench/tab-status'

/** What one dragged tab can move into: a thread's aside, or a panel with both a main tab and a right-sidebar tab. */
type DraggedMove =
  | { readonly kind: 'thread'; readonly tabId: string; readonly sessionId: string }
  | { readonly kind: 'panel'; readonly tabId: string; readonly panelId: string }

interface TabStripProps {
  readonly tabs: readonly TabView[]
  readonly send: (event: TabsEvent) => void
  readonly t: MainTabsTranslate
  /** The new-tab command's keys, shown in the "+" tooltip. */
  readonly newTabKeys: string
  /** Rename one thread's explicit title; rejects when the Host refuses it. */
  readonly renameThread: (sessionId: string, title: string) => Promise<void>
  readonly closeButtonPosition?: CloseButtonPosition
  /** Every tab gets the same width instead of sizing to its title. */
  readonly fixedWidth?: boolean
  /** Project name per thread workspace id, shown before thread titles; absent hides project names. */
  readonly projectNames?: ReadonlyMap<string, string>
  /** Resolved project colour per thread workspace id: a palette class, or a custom `#rrggbb`. */
  readonly projectChips?: Readonly<Record<string, TabProjectChip>>
}

/** One glyph per thread tab, most urgent first: a question or approval waits, then work in progress, then a failed last turn, then an unseen finish. */
export const threadTabStatus = (facts: {
  readonly needsYou: boolean
  readonly running: boolean
  readonly failed?: boolean
  readonly unread: boolean
  /**
   * The thread list's status with subagents rolled up (thread-status-client), when a list publishes one: it decides
   * Needs you, Working and Failed, so a parent waiting on its child is Working here as in the list. Unread stays this
   * tab's own fact, shown only where the list calls the thread Ready.
   */
  readonly listed?: WorkStatus | undefined
}): TabStatus | null => {
  if (facts.listed !== undefined) {
    if (facts.listed === 'needs-you') return 'needsYou'
    if (facts.listed === 'working') return 'running'
    if (facts.listed === 'failed') return 'failed'
    return facts.listed === 'ready' && facts.unread ? 'unread' : null
  }
  if (facts.needsYou) return 'needsYou'
  if (facts.running) return 'running'
  if (facts.failed === true) return 'failed'
  if (facts.unread) return 'unread'
  return null
}

const statusLabel = { running: 'running', needsYou: 'needsYou', failed: 'failed', unread: 'unread' } as const satisfies Record<TabStatus, string>

/** DSH's dock-kit strip glyphs (`dsh-client-ui-dockkit`): a 1px cross and plus on a 16px grid, drawn at 14px. */
const CloseGlyph = (): ReactElement => (
  <svg aria-hidden width={14} height={14} viewBox="0 0 16 16" fill="none" strokeWidth={1}>
    <path d="M3.5 3.5L12.5 12.5" stroke="currentColor" />
    <path d="M12.5 3.5L3.5 12.5" stroke="currentColor" />
  </svg>
)

const PlusGlyph = (): ReactElement => (
  <svg aria-hidden width={14} height={14} viewBox="0 0 16 16" fill="none" strokeWidth={1}>
    <path d="M8 2V14" stroke="currentColor" />
    <path d="M2 8H14" stroke="currentColor" />
  </svg>
)

/** The 2px caret the dock-kit strip draws where a dragged tab will land. */
const DROP_CARET =
  "dshx:before:absolute dshx:before:top-1 dshx:before:-left-1.5 dshx:before:h-5 dshx:before:w-0.5 dshx:before:bg-(--dsw-alias-brand-primary-new-colorprimary-new-color) dshx:before:content-['']"

/** Square 28px strip buttons, as the dock-kit `addTab` and `iconButton`. */
const STRIP_BUTTON =
  'dshx:flex dshx:size-7 dshx:flex-none dshx:cursor-pointer dshx:items-center dshx:justify-center dshx:rounded-(--dsw-radius-sm) dshx:text-muted-foreground dshx:outline-none dshx:hover:bg-accent dshx:hover:text-foreground dshx:focus-visible:ring-2 dshx:focus-visible:ring-ring'

/**
 * `<html data-main-tabs>` while any strip is mounted. Counted: a slot that re-registers mounts its new strip before the
 * old one unmounts, and the old strip's cleanup must not clear the mark the new one set.
 */
let mountedStrips = 0
export class StripPresence {
  static readonly mount = (): (() => void) => {
    mountedStrips += 1
    document.documentElement.setAttribute('data-main-tabs', '')
    return () => {
      mountedStrips = Math.max(0, mountedStrips - 1)
      if (mountedStrips === 0) document.documentElement.removeAttribute('data-main-tabs')
    }
  }
}

export const TabStrip = (props: TabStripProps): ReactElement => {
  const { tabs, send, t } = props
  const closeButtonPosition = props.closeButtonPosition ?? DEFAULT_CLOSE_BUTTON_POSITION
  const scroller = useRef<HTMLDivElement>(null)
  const [overflowing, setOverflowing] = useState(false)
  const [dropIndex, setDropIndex] = useState<number | null>(null)
  const [status, setStatus] = useState('')
  const [asideDrop, setAsideDrop] = useState(false)
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null)
  const dragged = useRef<string | null>(null)
  const asideColumn = useRef<HTMLElement | null>(null)
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const activeId = tabs.find(tab => tab.active)?.id
  // One chrome (round five B1): a folded sidebar draws its open header row over the start of this strip
  // (thread-sidebar's sidebar-fold.ts) only while a strip is mounted to make room for it.
  useLayoutEffect(() => StripPresence.mount(), [])
  const renameTab = async (tab: TabView, title: string): Promise<void> => {
    if (tab.kind !== 'thread') return
    try {
      await props.renameThread(tab.sessionId, title)
      setRenamingTabId(null)
      setStatus('')
    } catch {
      setStatus(t('renameFailed'))
    }
  }
  /** The dragged tab's move target, or null when this tab stays in the strip (reorder or start tab). */
  const draggedMove = (): DraggedMove | null => {
    const view = tabsRef.current.find(tab => tab.id === dragged.current)
    if (view === undefined) return null
    if (view.kind === 'thread') return { kind: 'thread', tabId: view.id, sessionId: view.sessionId }
    return view.kind === 'panel' ? { kind: 'panel', tabId: view.id, panelId: view.panelId } : null
  }
  const clearAsideTarget = useCallback((): void => {
    asideColumn.current?.removeAttribute(ASIDE_DROP_ATTRIBUTE)
    asideColumn.current = null
    setAsideDrop(false)
  }, [])

  useEffect(() => {
    const columnUnder = (event: DragEvent): HTMLElement | null => asideDropColumn(window.document, { x: event.clientX, y: event.clientY })
    /** A drop on the right sidebar moves the tab there: the side panel takes it, then the main tab goes away. */
    const moveDraggedToAside = (): void => {
      const target = draggedMove()
      if (target === null) return
      const taken = target.kind === 'thread' ? requestThreadAside(target.sessionId) : requestPanelAside(target.panelId)
      if (!taken) {
        setStatus(t(target.kind === 'thread' ? 'sidePanelUnavailable' : 'panelAsideUnavailable'))
        return
      }
      send({ type: 'tab.close', tabId: target.tabId })
    }
    const onDragOver = (event: DragEvent): void => {
      if (draggedMove() === null) {
        clearAsideTarget()
        return
      }
      const column = columnUnder(event)
      if (column !== asideColumn.current) {
        asideColumn.current?.removeAttribute(ASIDE_DROP_ATTRIBUTE)
        column?.setAttribute(ASIDE_DROP_ATTRIBUTE, '')
        asideColumn.current = column
        setAsideDrop(column !== null)
      }
      if (column === null) return
      event.preventDefault()
      if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'move'
    }
    const onDrop = (event: DragEvent): void => {
      if (columnUnder(event) === null || draggedMove() === null) return
      event.preventDefault()
      moveDraggedToAside()
      clearAsideTarget()
    }
    const onDragEnd = (): void => clearAsideTarget()
    window.addEventListener('dragover', onDragOver, true)
    window.addEventListener('drop', onDrop, true)
    window.addEventListener('dragend', onDragEnd, true)
    return () => {
      window.removeEventListener('dragover', onDragOver, true)
      window.removeEventListener('drop', onDrop, true)
      window.removeEventListener('dragend', onDragEnd, true)
      asideColumn.current?.removeAttribute(ASIDE_DROP_ATTRIBUTE)
      asideColumn.current = null
    }
  }, [clearAsideTarget, send, t])

  useEffect(() => {
    const element = scroller.current
    if (element === null) return
    const measure = (): void => {
      setOverflowing(element.scrollWidth > element.clientWidth + 1)
      revealTabInStrip(element, element.querySelector('[role="tab"][aria-selected="true"]'))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    for (const child of Array.from(element.children)) observer.observe(child)
    return () => observer.disconnect()
  }, [tabs.length])

  useEffect(() => {
    const element = scroller.current
    if (element !== null) revealTabInStrip(element, element.querySelector('[role="tab"][aria-selected="true"]'))
  }, [activeId])

  const focusTab = (index: number): void => {
    const nodes = scroller.current?.querySelectorAll<HTMLElement>('[role="tab"]')
    if (nodes === undefined || nodes.length === 0) return
    nodes[(index + nodes.length) % nodes.length]?.focus()
  }

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>, tab: TabView, index: number): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      send({ type: 'tab.select', tabId: tab.id })
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault()
      send({ type: 'tab.close', tabId: tab.id })
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault()
      focusTab(index + (event.key === 'ArrowRight' ? 1 : -1))
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      focusTab(event.key === 'Home' ? 0 : tabs.length - 1)
    }
  }

  const dropAtEnd = (): void => {
    const tabId = dragged.current
    if (tabId !== null) send({ type: 'tab.move', tabId, toIndex: tabs.length - 1 })
    setDropIndex(null)
  }

  return (
    <div
      // The strip on the nav surface, only the selected tab on the canvas (council round 6 B6), as the workbench strip.
      className="dshx-root dshx:flex dshx:h-[38px] dshx:shrink-0 dshx:items-center dshx:gap-1 dshx:surface-nav dshx:pt-2.5 dshx:pr-1.5 dshx:text-[length:var(--dsh-content-font-size-secondary,13px)]"
      data-window-drag=""
      style={{ paddingInlineStart: 'calc(var(--dsh-frame-leading-clearance, 0px) + var(--dshfiles-sidebar-overhang, 0px) + 10px)' }}
    >
      <div
        ref={scroller}
        role="tablist"
        aria-label={t('stripLabel')}
        aria-orientation="horizontal"
        className="dshx:flex dshx:min-w-0 dshx:flex-[0_1_auto] dshx:items-center dshx:overflow-x-auto dshx:overflow-y-hidden dshx:[scrollbar-width:none] dshx:[&::-webkit-scrollbar]:hidden"
        onWheel={event => {
          if (event.deltaY === 0 || scroller.current === null) return
          scroller.current.scrollLeft += event.deltaY
        }}
        onDragLeave={event => {
          if (!event.currentTarget.contains(event.relatedTarget instanceof Node ? event.relatedTarget : null)) setDropIndex(null)
        }}
      >
        {tabs.map((tab, index) => {
          const project = tab.kind === 'thread' && tab.workspaceId !== undefined ? props.projectNames?.get(tab.workspaceId) : undefined
          const fullTitle = project === undefined ? tab.title : `${project} / ${tab.title}`
          const label = tab.status === null ? fullTitle : `${fullTitle}, ${t(statusLabel[tab.status])}`
          const previous = tabs[index - 1]
          const projectChip = tab.kind === 'thread' && tab.workspaceId !== undefined ? props.projectChips?.[tab.workspaceId] : undefined
          const closeButton = tab.pinned ? null : (
            <button
              type="button"
              tabIndex={-1}
              aria-label={t('close', { title: tab.title })}
              className={cn(
                'dshx:flex dshx:size-5 dshx:flex-none dshx:cursor-pointer dshx:items-center dshx:justify-center dshx:rounded-(--dsw-radius-sm) dshx:text-(--dsw-alias-label-tertiary) dshx:hover:bg-accent dshx:hover:text-foreground',
                closeButtonPosition === 'left' ? 'dshx:mr-1' : 'dshx:ml-1',
              )}
              onClick={event => {
                event.stopPropagation()
                send({ type: 'tab.close', tabId: tab.id })
              }}
            >
              <CloseGlyph />
            </button>
          )
          return (
            <ContextMenu key={tab.id}>
              {previous === undefined ? null : (
                <span
                  aria-hidden
                  className={cn(
                    'dshx:flex dshx:h-7 dshx:w-px dshx:flex-none dshx:items-center dshx:justify-center dshx:before:h-full dshx:before:w-px dshx:before:content-[""]',
                    previous.active || tab.active ? 'dshx:before:bg-transparent' : 'dshx:before:bg-(--dsh-main-tab-divider)',
                  )}
                />
              )}
              <TooltipProvider delayDuration={500}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <ContextMenuTrigger asChild>
                      <div
                        role="tab"
                        aria-selected={tab.active}
                        aria-label={label}
                        data-tab-id={tab.id}
                        data-pinned={tab.pinned || undefined}
                        data-preview={tab.preview || undefined}
                        tabIndex={tab.active || (activeId === undefined && index === 0) ? 0 : -1}
                        draggable={renamingTabId !== tab.id}
                        className={cn(
                          'dshx:group dshx:relative dshx:flex dshx:h-7 dshx:cursor-pointer dshx:items-center dshx:bg-(--dsh-main-tab-bg) dshx:pr-2.5 dshx:pl-3 dshx:leading-none dshx:whitespace-nowrap dshx:text-muted-foreground dshx:outline-none dshx:select-none dshx:hover:bg-(--dsh-main-tab-bg-hover) dshx:focus-visible:ring-2 dshx:focus-visible:ring-ring dshx:focus-visible:ring-inset',
                          // A press answers within 80ms (DESIGN.md › Motion), on a phone tap as on a click.
                          'dshx:transition-[background-color] dshx:duration-(--dshx-duration-hover) dshx:active:bg-accent',
                          props.fixedWidth === true
                            ? 'dshx:w-[160px] dshx:flex-none'
                            : cn('dshx:max-w-[190px] dshx:flex-[0_1_auto]', tab.pinned ? 'dshx:min-w-0' : 'dshx:min-w-[100px]'),
                          tab.active && 'dshx:bg-background dshx:text-foreground dshx:hover:bg-background',
                          !tab.available && 'dshx:opacity-50',
                          dropIndex === index && DROP_CARET,
                        )}
                        onClick={() => send({ type: 'tab.select', tabId: tab.id })}
                        onDoubleClick={() => send({ type: 'tab.keep', tabId: tab.id })}
                        onMouseDown={event => {
                          if (event.button === 1) event.preventDefault()
                        }}
                        onAuxClick={event => {
                          if (event.button !== 1) return
                          event.preventDefault()
                          send({ type: 'tab.close', tabId: tab.id })
                        }}
                        onKeyDown={event => onTabKeyDown(event, tab, index)}
                        onDragStart={event => {
                          dragged.current = tab.id
                          setAsideDrop(false)
                          if (tab.kind === 'thread') {
                            ThreadMentionDrag.write(event.dataTransfer, tab.sessionId)
                            return
                          }
                          event.dataTransfer.effectAllowed = 'move'
                          event.dataTransfer.setData('text/plain', tab.title)
                        }}
                        onDragOver={event => {
                          if (dragged.current === null) return
                          event.preventDefault()
                          const box = event.currentTarget.getBoundingClientRect()
                          setDropIndex(event.clientX > box.left + box.width / 2 ? index + 1 : index)
                        }}
                        onDrop={event => {
                          event.preventDefault()
                          const tabId = dragged.current
                          if (tabId === null || dropIndex === null) return
                          const from = tabs.findIndex(candidate => candidate.id === tabId)
                          send({ type: 'tab.move', tabId, toIndex: from < dropIndex ? dropIndex - 1 : dropIndex })
                          setDropIndex(null)
                        }}
                        onDragEnd={() => {
                          dragged.current = null
                          setDropIndex(null)
                          clearAsideTarget()
                        }}
                      >
                        {closeButtonPosition === 'left' ? closeButton : null}
                        <span className="dshx:flex dshx:min-w-0 dshx:flex-auto dshx:items-center dshx:gap-[5px] dshx:overflow-hidden dshx:leading-[1.4]">
                          {tab.kind === 'start' ? <CompassGlyph size={16} className="dshx:flex-none dshx:text-(--dsw-alias-label-tertiary)" /> : null}
                          {tab.kind === 'thread' ? (
                            <span className="dshx:flex dshx:size-4 dshx:flex-none dshx:items-center dshx:justify-center" data-tab-status-slot="">
                              {tab.status === null ? (
                                project === undefined ? (
                                  <TabComposeGlyph active={tab.active} />
                                ) : (
                                  <TabIdleGlyph />
                                )
                              ) : (
                                <TabStatusGlyph
                                  status={tab.status}
                                  decorative
                                  className="dshx:flex-none dshx:transition-opacity dshx:duration-(--dshx-duration-fade) dshx:starting:opacity-0"
                                />
                              )}
                            </span>
                          ) : null}
                          {tab.kind === 'panel' && tab.destination !== undefined ? (
                            // A page names its destination with the rail glyph, in its nav tone on its tile while active
                            // (round five B4, round nine B2); a page with its own place glyph (AI accounts, Plugins) shows that one.
                            <TabDestinationGlyph destination={tab.destination} panelId={tab.panelId} active={tab.active} />
                          ) : null}
                          {project === undefined ? null : (
                            // The project's tile (round five T5); the tab's spoken name and tooltip carry its name.
                            <ProjectMark name={project} size="dense" data-tab-project="" {...TabProjectMark.paint(projectChip)} />
                          )}
                          {tab.kind === 'thread' && renamingTabId === tab.id ? (
                            <InlineTitleEditor
                              value={tab.title}
                              label={t('renameThread')}
                              className="dshx:h-5 dshx:min-w-20 dshx:border-0 dshx:bg-transparent dshx:p-0 dshx:shadow-none dshx:text-inherit dshx:focus-visible:ring-0"
                              onCancel={() => setRenamingTabId(null)}
                              onCommit={title => void renameTab(tab, title)}
                            />
                          ) : (
                            // The active tab's label is ink at 500 (round five B5); every other tab keeps the strip's one
                            // secondary ink, preview or kept (council round 18 B2.1).
                            <span className={cn('dshx:min-w-0 dshx:flex-1 dshx:truncate', tab.active && 'dshx:font-medium')}>{tab.title}</span>
                          )}
                          {tab.pinned ? <PinIcon aria-label={t('pinned')} size={12} className="dshx:flex-none dshx:text-(--dsw-alias-label-tertiary)" /> : null}
                        </span>
                        {closeButtonPosition === 'right' ? closeButton : null}
                      </div>
                    </ContextMenuTrigger>
                  </TooltipTrigger>
                  <TooltipContent>{tab.available ? fullTitle : `${fullTitle} — ${t('unavailable')}`}</TooltipContent>
                </Tooltip>
              </TooltipProvider>
              <ContextMenuContent className="dshx-root">
                <TabMenuItems tab={tab} tabs={tabs} send={send} t={t} onRename={() => setRenamingTabId(tab.id)} onStatus={setStatus} />
              </ContextMenuContent>
            </ContextMenu>
          )
        })}
      </div>
      <TooltipProvider delayDuration={500}>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={t('newTab')}
              className={cn(STRIP_BUTTON, 'dshx:relative', dropIndex === tabs.length && DROP_CARET)}
              onClick={() => send({ type: 'tab.new' })}
              onDragOver={event => {
                if (dragged.current === null) return
                event.preventDefault()
                setDropIndex(tabs.length)
              }}
              onDrop={event => {
                event.preventDefault()
                dropAtEnd()
              }}
            >
              <PlusGlyph />
            </button>
          </TooltipTrigger>
          <TooltipContent>{props.newTabKeys === '' ? t('newTab') : `${t('newTab')} (${props.newTabKeys})`}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <div
        aria-hidden
        className="dshx:h-7 dshx:min-w-6 dshx:flex-1"
        onDragOver={event => {
          if (dragged.current === null) return
          event.preventDefault()
          setDropIndex(tabs.length)
        }}
        onDrop={event => {
          event.preventDefault()
          dropAtEnd()
        }}
      />
      {overflowing ? (
        <DropdownMenu>
          <TooltipProvider delayDuration={500}>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger aria-label={t('allTabs')} className={STRIP_BUTTON}>
                  <ChevronDownIcon aria-hidden size={15} />
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent>{t('allTabs')}</TooltipContent>
            </Tooltip>
          </TooltipProvider>
          <DropdownMenuContent align="end" className="dshx-root dshx:max-h-96 dshx:max-w-80">
            {tabs.map(tab => (
              <DropdownMenuItem key={tab.id} onSelect={() => send({ type: 'tab.select', tabId: tab.id })} className={cn(tab.active && 'dshx:font-semibold')}>
                <span className="dshx:truncate">{tab.title}</span>
                {tab.status === null ? null : <TabStatusGlyph status={tab.status} label={t(statusLabel[tab.status])} className="dshx:ml-auto" />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {status ? (
        <span className="dshx:sr-only" role="status">
          {status}
        </span>
      ) : null}
      {asideDrop
        ? createPortal(
            <div
              role="status"
              data-dshfiles-aside-drop-hint=""
              className="dshx-root dshx:pointer-events-none dshx:fixed dshx:top-1/2 dshx:right-4 dshx:z-[80] dshx:-translate-y-1/2 dshx:rounded-(--dsw-radius-md) dshx:border dshx:border-(--dsw-alias-border-l3) dshx:bg-(--dsw-alias-bg-layer-1) dshx:px-3 dshx:py-1.5 dshx:text-[length:var(--dsh-content-font-size-secondary,13px)] dshx:text-(--dsw-alias-label-primary) dshx:shadow-lg"
            >
              {t('moveToSidePanel')}
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}
