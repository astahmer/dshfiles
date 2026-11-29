/**
 * Trigger candidate menu: renders the InputTriggerService menu store into the
 * conversation.input.overlay anchor. Closed state renders null (the overlay
 * slot stays mounted); groups render in roster order under localized title
 * rows. A pending group keeps showing the items it already had (the reducer
 * retains them across a query refinement) and falls back to two skeleton
 * rows only while it has none; a group that misses the settle deadline says it did not load and how to retry instead
 * of keeping its skeleton forever; pointer picks route back through
 * the service (combobox pattern — focus never leaves the textarea, so rows
 * are mousedown-handled and the highlight is exposed via
 * aria-activedescendant on the listbox). A row reads its glyph (a neutral one
 * when it has none but other rows do), title, then its id as a muted hint (in a
 * `/` menu the slash command to type), then the description. A source publishing crumbs gets a breadcrumb
 * header pinned above the scrolling list.
 */
import { AtSignIcon, ChevronRightIcon, HashIcon, SquareSlashIcon } from '@dshfiles/plugin-ui/icons'
import { useCloseWatcher } from '@dshfiles/plugin-ui/hooks/close-watcher'
import { MenuSurface } from '@deepseek-ai/dsh-client-ui-primitives'
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import { ReferenceIconRegular, useAnchoredMaxHeight } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import css from './MenuView.module.css'
import type { MenuViewInjected } from './slots.js'
import type { MenuKey } from './locales.js'
import type { InputTriggerCandidate } from '../types.js'

/** Full menu props: injected face + the locale seat. */
export type MenuViewProps = MenuViewInjected & PropsLocale<'slash.menu'>

/** Height cap that fits the two headings and eight built-in command rows. */
const MAX_HEIGHT = 400

/**
 * Viewport top margin: the conversation header's 76px block (title row plus
 * view tabs, ui-conversation) plus 8px of air, so a tall list stops below the
 * header instead of sliding under it.
 */
const TOP_MARGIN = 84

/**
 * The neutral glyph a row without its own draws while other rows of the menu have one (round 10b: icons on every row
 * of a menu or on none), by the menu's trigger.
 */
const FALLBACK_GLYPHS = { '/': SquareSlashIcon, '@': AtSignIcon, '#': HashIcon } as const

/** The muted id beside a row's title: the slash command to type in a `/` menu, the bare alias elsewhere. */
export const rowAlias = (trigger: string | undefined, item: Pick<InputTriggerCandidate, 'name' | 'label'>): string | undefined => {
  if (item.label === undefined) return undefined
  if (trigger === '/') return `/${item.name}`
  return item.label.toLowerCase() === item.name.toLowerCase() ? undefined : item.name
}

/** DOM id of one option row (the aria-activedescendant target). */
function optionId(source: string, index: number): string {
  return `dsh-slash-option-${source}-${index}`
}

interface MenuRowProps {
  readonly source: string
  readonly index: number
  readonly item: InputTriggerCandidate
  readonly active: boolean
  readonly previousSection: string | undefined
  /** The menu's trigger character, which shapes the alias hint and the fallback glyph. */
  readonly trigger: string | undefined
  /** Draw the fallback glyph when the row has none (another row of the menu has an icon). */
  readonly iconSeat: boolean
  readonly t: MenuViewProps['t']
  readonly onPick: MenuViewInjected['onPick']
  readonly onHover: MenuViewInjected['onHover']
}

/**
 * One candidate row. Memoized because a menu update usually leaves most rows' props untouched: a
 * refinement keeps every row (stale-while-revalidate), a highlight move changes two, and a
 * multi-source menu settles one group at a time. Without the memo each of those reconciled all 40 rows.
 */
const MenuRow = memo(({ source, index, item, active, previousSection, trigger, iconSeat, t, onPick, onHover }: MenuRowProps) => {
  const alias = rowAlias(trigger, item)
  const Fallback = trigger === '@' || trigger === '#' ? FALLBACK_GLYPHS[trigger] : FALLBACK_GLYPHS['/']
  return (
    <Fragment>
      {item.section !== undefined && item.section !== previousSection ? (
        <div className={css.sectionTitle} role="presentation">
          {item.section}
          {item.sectionHint === undefined ? null : (
            <span className={css.sectionHint} data-trigger-section-hint="">
              {item.sectionHint}
            </span>
          )}
        </div>
      ) : null}
      <button
        id={optionId(source, index)}
        type="button"
        role="option"
        aria-selected={active}
        className={clsx(css.item, active && css.active)}
        // mousedown, not click: the textarea keeps focus (combobox
        // pattern) — preventing default stops the focus steal, and the
        // pick runs before any blur-driven teardown.
        onMouseDown={ev => {
          ev.preventDefault()
          onPick(source, index)
        }}
        // mousemove, not mouseenter: real pointer motion moves the
        // shared highlight; keyboard scrolling rows under a resting
        // pointer must not steal it back.
        onMouseMove={
          active
            ? undefined
            : () => {
                onHover(source, index)
              }
        }
      >
        {item.icon !== undefined ? (
          <span className={css.itemIcon} aria-hidden>
            {typeof item.icon === 'string' ? <ReferenceIconRegular kind={item.icon} size={14} /> : <item.icon size={14} />}
          </span>
        ) : iconSeat ? (
          <span className={css.itemIcon} aria-hidden data-trigger-fallback-icon="">
            <Fallback size={14} strokeWidth={1.5} />
          </span>
        ) : null}
        <span className={css.itemName}>{item.label ?? item.name}</span>
        {alias === undefined ? null : <span className={css.itemAlias}>{alias}</span>}
        {item.description !== undefined && <span className={css.itemDescription}>{item.description}</span>}
        {item.drill === true && (
          <span className={css.trailing}>
            {/* Visual hint only: Tab drills the highlighted row (the
              keyboard twin of the chevron, which owns the aria label). */}
            <span className={css.drillHintText} aria-hidden>
              {t('drill.hint')}
            </span>
            <kbd className={css.drillHint} aria-hidden>
              {t('drill.key')}
            </kbd>
            <span
              role="button"
              aria-label={t('drill.aria')}
              className={css.drill}
              // mousedown so the composer keeps focus, same as the row;
              // stopPropagation keeps the row's settling pick out of it.
              onMouseDown={ev => {
                ev.preventDefault()
                ev.stopPropagation()
                onPick(source, index, 'drill')
              }}
            >
              <ChevronRightIcon strokeWidth={1.5} size={12} />
            </span>
          </span>
        )}
      </button>
    </Fragment>
  )
})

/**
 * Render the candidate menu overlay entry.
 * @param props - injected face (the menu store and the pick route); `t` rides the standard locale seat.
 * @returns the dropdown while open; null while closed.
 */
export function MenuView({ menu, headers, onPick, onCrumb, onHover, onDismiss, t }: MenuViewProps) {
  // The server getters let the menu render to static markup (its row tests); the browser never uses them.
  const state = useSyncExternalStore(
    fn => menu.subscribe(fn),
    () => menu.getSnapshot(),
    () => menu.getSnapshot(),
  )
  const crumbs = useSyncExternalStore(
    fn => headers.subscribe(fn),
    () => headers.getSnapshot(),
    () => headers.getSnapshot(),
  )
  const listRef = useRef<HTMLDivElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const [hasOverflowBelow, setHasOverflowBelow] = useState(false)
  // The list is bottom-anchored above the composer; clamp the design cap to
  // the space above it, re-measured on every store update (the anchor moves
  // when the composer grows).
  const maxHeight = useAnchoredMaxHeight(listRef, MAX_HEIGHT, state, TOP_MARGIN)
  const updateOverflowHint = useCallback(() => {
    const viewport = viewportRef.current
    setHasOverflowBelow(viewport !== null && viewport.scrollTop + viewport.clientHeight < viewport.scrollHeight - 1)
  }, [])
  useLayoutEffect(() => {
    updateOverflowHint()
  }, [state, maxHeight, updateOverflowHint])
  useCloseWatcher(state.open, onDismiss)
  const highlight = state.open ? state.highlight : null
  // Escape closes the picker wherever focus sits: the + button owns focus after
  // a tap, so the controller's composer keydown never sees the key there.
  useEffect(() => {
    if (!state.open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onDismiss()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [state.open, onDismiss])
  // Focus stays in the textarea (combobox pattern), so the browser never
  // scrolls the active option into view on keyboard moves — do it here.
  useEffect(() => {
    if (highlight === null) return
    document.getElementById(optionId(highlight.source, highlight.index))?.scrollIntoView({ block: 'nearest' })
  }, [highlight])
  // Dismiss on pointer outside the menu AND outside the composer card
  // (clicking the textarea or bottom bar must not close the menu).
  useEffect(() => {
    if (!state.open) return
    const onPointerDown = (ev: PointerEvent): void => {
      if (!(ev.target instanceof Node)) return
      if (listRef.current?.contains(ev.target)) return
      const composerCard = listRef.current?.closest('[data-composer-card]')
      if (composerCard?.contains(ev.target)) return
      onDismiss()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [state.open, onDismiss])
  if (!state.open) return null
  const trigger = state.hit?.trigger
  const iconSeat = state.groups.some(group => group.items.some(item => item.icon !== undefined))
  const surface = (
    // The listbox role sits on the scrolling viewport, not this shell: a
    // breadcrumb header is not an option, and a listbox may not carry one.
    <MenuSurface ref={listRef} className={css.menu} style={{ maxHeight }} data-trigger-menu="" data-overflow-below={hasOverflowBelow || undefined}>
      {state.groups.map(group => {
        const trail = crumbs.get(group.source)
        return trail === undefined ? null : (
          <nav key={group.source} className={css.crumbs} aria-label={t('crumbs.aria')}>
            {trail.map((crumb, index) => (
              <Fragment key={`${String(index)}-${crumb.value}`}>
                {index > 0 && (
                  <span className={css.crumbSeparator} aria-hidden>
                    <ChevronRightIcon size={14} strokeWidth={1.5} />
                  </span>
                )}
                <button
                  type="button"
                  className={clsx(css.crumb, crumb.current === true && css.crumbCurrent)}
                  aria-current={crumb.current === true ? 'location' : undefined}
                  disabled={crumb.current === true}
                  // mousedown, not click: the composer keeps focus, same as a row.
                  onMouseDown={ev => {
                    ev.preventDefault()
                    onCrumb(group.source, index)
                  }}
                >
                  {crumb.label}
                </button>
              </Fragment>
            ))}
          </nav>
        )
      })}
      <div
        ref={viewportRef}
        className={css.viewport}
        role="listbox"
        aria-label={t('suggestions.aria')}
        aria-activedescendant={highlight !== null ? optionId(highlight.source, highlight.index) : undefined}
        onScroll={updateOverflowHint}
      >
        {state.groups.map(group =>
          group.status === 'ready' && group.items.length === 0 ? null : (
            <Fragment key={group.source}>
              {/* SAFETY: The slash.menu lookup passes unknown source names through verbatim; assertion preserves the typed key while displaying custom labels. */}
              {group.showGroupTitle === false || group.items.some(item => item.section !== undefined) ? null : (
                <div className={css.groupTitle} role="presentation" data-source={group.source}>
                  {t(group.source as MenuKey)}
                </div>
              )}
              {group.status === 'unavailable' ? (
                <p className={css.unavailable} role="status" data-source={group.source} data-trigger-unavailable="">
                  {t('unavailable')}
                </p>
              ) : group.status === 'pending' && group.items.length === 0 ? (
                <div role="status" aria-label={t('loading')} data-source={group.source}>
                  <div className={css.skeletonRow}>
                    <span className={css.skeletonBar} style={{ width: '32%' }} />
                  </div>
                  <div className={css.skeletonRow}>
                    <span className={css.skeletonBar} style={{ width: '48%' }} />
                  </div>
                </div>
              ) : (
                group.items.map((item, index) => (
                  <MenuRow
                    key={optionId(group.source, index)}
                    source={group.source}
                    index={index}
                    item={item}
                    active={highlight !== null && highlight.source === group.source && highlight.index === index}
                    previousSection={group.items[index - 1]?.section}
                    trigger={trigger}
                    iconSeat={iconSeat}
                    t={t}
                    onPick={onPick}
                    onHover={onHover}
                  />
                ))
              )}
            </Fragment>
          ),
        )}
      </div>
    </MenuSurface>
  )
  // The phone presents a picker as the app's bottom sheet; the kit rule positions it against the viewport, which
  // only works once the surface leaves the composer's transformed card. Desktop keeps the anchored dropdown.
  const phoneShell = typeof document !== 'undefined' && document.documentElement.hasAttribute('data-shell-phone-nav')
  return phoneShell ? createPortal(surface, document.body) : surface
}
