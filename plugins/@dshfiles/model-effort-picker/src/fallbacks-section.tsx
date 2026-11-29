import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import type { ModelDirectoryState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { ModelSelection } from '@deepseek-ai/dsh-api-session-controller/types'
import { aiAccountsApi } from '@dshfiles/ai-accounts/api'
import { aiAccountsModelFallbackApi, FALLBACK_RETURN_POLICIES, type FallbackRoute, type ModelFallbackSnapshot } from '@dshfiles/ai-accounts/model-fallback-api'
import { useApi, useApiQuery } from '@dshfiles/dshx/client'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@dshfiles/plugin-ui/components/ui/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@dshfiles/plugin-ui/components/ui/select'
import { ChevronRightIcon, EllipsisIcon, PlusIcon, Undo2Icon } from '@dshfiles/plugin-ui/icons'
import { cn } from '@dshfiles/plugin-ui/lib/utils'
import { AccountColor, AccountDot, type AccountAccent } from '@dshfiles/ai-accounts/account-color'
import { ModelPickerModel, type ModelQuota } from './model-picker-model.js'
import { BrandMark, InfoHint, quotaTone } from './picker-atoms.js'

const RETURN_LABELS = {
  stay: 'stay on it',
  'next-turn': 'return next turn',
} satisfies Record<ModelFallbackSnapshot['returnPolicy'], string>

/** One rung as the list shows it. */
export interface FallbackRow {
  readonly id: string
  readonly model: string
  readonly brand: ReturnType<typeof ModelPickerModel.brandFor>
  readonly account: string
  readonly tag: string
  readonly color: AccountAccent
  readonly quota: ModelQuota | undefined
  readonly serving: boolean
}

/**
 * Council picker round 1, N5: the fallback chain, collapsed to "Fallbacks · 2 routes ›". Expanded it is one numbered list
 * (a rank column before each mark, the account tag, the quota trailing), the return policy below it once there is a
 * route, and "Add fallback" always in the same place. Alt+Up and Alt+Down move a focused rung.
 */
export const FallbackList = (props: {
  readonly rows: readonly FallbackRow[]
  readonly expanded: boolean
  readonly onExpandedChange: (expanded: boolean) => void
  readonly returnPolicy: ModelFallbackSnapshot['returnPolicy']
  readonly disabled: boolean
  readonly canAdd: boolean
  readonly threadChain: boolean
  readonly serving: string | null
  readonly error: string | null
  readonly onAdd: () => void
  /** Round 7 W9: each write settles with the chain the Host confirmed, or why it refused. */
  readonly onRemove: (index: number) => Promise<FallbackWrite>
  readonly onMove: (from: number, to: number) => Promise<FallbackWrite>
  readonly onPolicyChange: (policy: ModelFallbackSnapshot['returnPolicy']) => void
  readonly onUseDefault: () => void
  readonly onReturn: () => void
}) => {
  const listId = useId()
  const count = props.rows.length
  const summary = count === 0 ? 'none' : count === 1 ? '1 route' : `${String(count)} routes`
  // Round 5 U5: a move from the keyboard or the actions menu says where the route went.
  const [moved, setMoved] = useState('')
  // Round 6 V7: a removed route's Actions button is gone, so focus moves to the route now at its rank (or the one above,
  // or Add fallback when none is left) once the chain updates, and the removal is announced.
  const focusAfterRemove = useRef<number | null>(null)
  const actionsAt = (index: number): HTMLElement | undefined => section.current?.querySelectorAll<HTMLElement>('[data-model-fallback-actions]')[index]
  const removeAt = (index: number): void => {
    const row = props.rows[index]
    if (row === undefined) return
    focusAfterRemove.current = index
    void FallbackEdits.remove({
      row,
      write: () => props.onRemove(index),
      announce: setMoved,
      // Rejected: the route stays, and so does focus, on its Actions button.
      refocus: () => {
        focusAfterRemove.current = null
        actionsAt(index)?.focus()
      },
    })
  }
  useEffect(() => {
    const index = focusAfterRemove.current
    const element = section.current
    if (index === null || element === null) return
    focusAfterRemove.current = null
    const remaining = [...element.querySelectorAll<HTMLElement>('[data-model-fallback-actions]')]
    const target = remaining[FallbackFocus.afterRemove({ index, count: remaining.length })] ?? element.querySelector<HTMLElement>('[data-model-fallback-add]')
    target?.focus()
  }, [props.rows.length])
  const moveTo = (from: number, to: number): void => {
    const row = props.rows[from]
    if (row === undefined) return
    void FallbackEdits.move({ row, write: () => props.onMove(from, to), announce: setMoved, refocus: () => actionsAt(from)?.focus() })
  }

  const move = (event: KeyboardEvent<HTMLLIElement>, index: number): void => {
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
    event.preventDefault()
    const to = index + (event.key === 'ArrowUp' ? -1 : 1)
    if (to >= 0 && to < count && !props.disabled) moveTo(index, to)
  }

  // Round 4 T10: opening the chain brings its heading to the top of the details body, so the routes show.
  const section = useRef<HTMLElement>(null)
  const opening = useRef(false)
  const toggle = (): void => {
    if (!props.expanded) opening.current = true
    props.onExpandedChange(!props.expanded)
  }
  useEffect(() => {
    if (!props.expanded || !opening.current) return
    opening.current = false
    const element = section.current
    const body = element?.closest('[data-model-details-body]')
    if (element === null || element === undefined || !(body instanceof HTMLElement)) return
    // Round 8 X1: show the whole editor down to its last control (the Add fallback / Reset row), scrolling the least
    // amount that does, with the top landing on a heading or row boundary under the line (never mid-row). The body never
    // grows for it. The chain can arrive a moment after the section opens, so the reveal follows it for a short while.
    const reveal = (): void => {
      const target = element.querySelector('[data-model-fallback-end]') ?? element
      const box = body.getBoundingClientRect()
      const top = FallbackReveal.plan({
        scrollTop: body.scrollTop,
        maxScroll: body.scrollHeight - body.clientHeight,
        below: target.getBoundingClientRect().bottom - (box.bottom - FallbackReveal.BOTTOM_FADE),
        boundaries: [...body.querySelectorAll(FallbackReveal.BOUNDARIES)].map(row => row.getBoundingClientRect().top - box.top),
      })
      if (top !== body.scrollTop) body.scrollTo({ top, behavior: 'auto' })
    }
    reveal()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(reveal)
    observer.observe(element)
    const stop = setTimeout(() => observer.disconnect(), FallbackReveal.SETTLE_MS)
    return () => {
      clearTimeout(stop)
      observer.disconnect()
    }
  }, [props.expanded])

  return (
    <section aria-label="Fallbacks" className="dshx:mt-3 dshx:max-[340px]:mt-1.5 dshx:flex dshx:flex-col dshx:gap-1" data-model-fallbacks ref={section}>
      {count === 0 ? (
        <>
          {/* Round 8 X1: with no route the row carries Add fallback itself, so nothing needs to open or scroll. */}
          <div className="dshx:flex dshx:min-w-0 dshx:items-center dshx:gap-1" data-model-fallback-end data-model-section-heading>
            <span className="dshx:flex dshx:h-8 dshx:min-w-0 dshx:items-center dshx:truncate dshx:text-xs dshx:font-medium dshx:pointer-coarse:h-11">
              Fallbacks <span className="dshx:ml-1 dshx:font-normal dshx:text-muted-foreground">· none</span>
            </span>
            <InfoHint description="Routes tried in order when this model request fails under Priority distribution." label="About fallbacks" />
            <span className="dshx:flex-1" />
            <Button
              className="dshx:h-7 dshx:gap-1 dshx:px-0! dshx:text-xs dshx:font-normal dshx:text-muted-foreground dshx:hover:bg-transparent dshx:hover:text-foreground dshx:pointer-coarse:h-11 dshx:mr-1.75 dshx:pointer-coarse:mr-1.5"
              data-model-fallback-add
              disabled={props.disabled || !props.canAdd}
              onClick={props.onAdd}
              size="xs"
              variant="ghost"
            >
              <PlusIcon aria-hidden="true" className="dshx:size-3.5" />
              Add fallback
            </Button>
          </div>
          <p className="dshx:hidden dshx:text-xs dshx:text-pretty dshx:text-muted-foreground dshx:pointer-coarse:block" data-model-fallbacks-help>
            Add a backup to try if this model fails.
          </p>
        </>
      ) : (
        <div className="dshx:flex dshx:min-w-0 dshx:items-center dshx:gap-1" data-model-section-heading>
          {/* Round 4 T10: the label, its chevron and its help icon sit together on the inspector's left edge, as effort's do. */}
          <button
            aria-controls={listId}
            aria-expanded={props.expanded}
            className="dshx:flex dshx:h-8 dshx:min-w-0 dshx:items-center dshx:gap-1 dshx:rounded-md dshx:px-0 dshx:text-left dshx:text-xs dshx:font-medium dshx:outline-none dshx:hover:text-foreground dshx:focus-visible:ring-2 dshx:focus-visible:ring-ring dshx:pointer-coarse:h-11"
            data-model-fallbacks-toggle
            onClick={toggle}
            type="button"
          >
            <span className="dshx:truncate">
              Fallbacks <span className="dshx:font-normal dshx:text-muted-foreground">· {summary}</span>
            </span>
          </button>
          <InfoHint description="Routes tried in order when this model request fails under Priority distribution." label="About fallbacks" />
          {/* The rest of the row opens it too, for the pointer only (round 5 U15: not a nameless button); the labelled toggle
            carries the state for assistive tech and the keyboard. */}
          <span
            aria-hidden="true"
            className="dshx:flex dshx:h-8 dshx:min-w-0 dshx:flex-1 dshx:items-center dshx:justify-end dshx:rounded-md dshx:outline-none dshx:focus-visible:ring-2 dshx:focus-visible:ring-ring dshx:pointer-coarse:h-11 dshx:pr-1.75 dshx:pointer-coarse:pr-1.5"
            data-model-fallbacks-chevron
            onClick={toggle}
          >
            <ChevronRightIcon aria-hidden="true" className={cn('dshx:size-3.5 dshx:shrink-0 dshx:text-muted-foreground', props.expanded && 'dshx:rotate-90')} />
          </span>
        </div>
      )}

      {props.expanded && count > 0 ? (
        <div className="dshx:flex dshx:flex-col dshx:gap-1" id={listId}>
          {/* Round 5 U11: on touch the help icon is hidden, so the chain says what it is. */}
          <p className="dshx:hidden dshx:text-xs dshx:text-pretty dshx:text-muted-foreground dshx:pointer-coarse:block" data-model-fallbacks-help>
            If this model fails, DSH tries these in order.
          </p>
          {props.serving === null ? null : (
            <div className="dshx:flex dshx:items-center dshx:gap-2 dshx:text-xs dshx:text-muted-foreground" role="status">
              <Undo2Icon aria-hidden="true" className="dshx:size-3.5 dshx:shrink-0" />
              <span className="dshx:min-w-0 dshx:flex-1 dshx:truncate">Serving {props.serving}</span>
              <Button className="dshx:pointer-coarse:h-11" disabled={props.disabled} onClick={props.onReturn} size="xs" variant="ghost">
                Return
              </Button>
            </div>
          )}

          <span className="dshx:sr-only" id={`${listId}-reorder`}>
            Alt+Arrow to reorder.
          </span>
          <span aria-live="polite" className="dshx:sr-only" data-model-fallback-announcer>
            {moved}
          </span>
          {count === 0 ? null : (
            <ol aria-label="Fallback order" className="dshx:flex dshx:flex-col dshx:gap-px">
              {props.rows.map((row, index) => (
                <li
                  aria-label={`Fallback ${String(index + 1)}: ${row.model} on ${row.account}${row.serving ? ', serving now' : ''}.`}
                  // Round 6 V8: the key hint is a description, not part of each route's name.
                  aria-describedby={`${listId}-reorder`}
                  className={cn(
                    // Round 8 X4: a route keeps a visible inset ring whenever it holds focus (after Alt+Arrow moves it too), as
                    // the menu items do.
                    'dshx:flex dshx:h-8 dshx:min-w-0 dshx:items-center dshx:gap-2 dshx:rounded-md dshx:text-xs dshx:outline-none dshx:focus:outline-2 dshx:focus:-outline-offset-2 dshx:focus:outline-solid dshx:focus:outline-(--dsw-alias-state-business-primary) dshx:pointer-coarse:h-11',
                    row.serving && 'dshx:bg-selected-wash',
                    // Round 7 W1: the route whose Actions menu is open shows it, so the menu never reads as the next one's.
                    'dshx:has-[[data-model-fallback-actions][data-state=open]]:bg-accent/50',
                  )}
                  data-model-fallback-rung
                  key={row.id}
                  onKeyDown={event => move(event, index)}
                  tabIndex={0}
                >
                  <span aria-hidden="true" className="dshx:w-4 dshx:shrink-0 dshx:tabular-nums dshx:text-muted-foreground" data-model-fallback-rank>
                    {index + 1}
                  </span>
                  <BrandMark brand={row.brand} className="dshx:size-4" name={row.model} />
                  <span className="dshx:min-w-0 dshx:flex-1 dshx:truncate">{row.model}</span>
                  {/* Round 5 U5: the account in a fixed left-aligned slot, so the dots line up as in the list. */}
                  <span
                    className="dshx:flex dshx:w-12 dshx:shrink-0 dshx:items-center dshx:gap-1 dshx:text-2xs dshx:text-muted-foreground"
                    data-model-fallback-account
                  >
                    <AccountDot accent={row.color} className="dshx:size-1.5" />
                    {row.tag}
                  </span>
                  <span
                    className={cn(
                      // Round 6 V11: with a mouse the quota ends where the account quotas end, 7 px past the gap.
                      // Round 7 W5: on touch too, into the 44 pt Actions box's empty left part (the button still takes the taps).
                      'dshx:w-9 dshx:shrink-0 dshx:text-right dshx:tabular-nums dshx:pointer-fine:-mr-1.75 dshx:pointer-coarse:-mr-5.5',
                      row.quota === undefined ? 'dshx:text-muted-foreground' : quotaTone(row.quota.percent),
                    )}
                    data-model-fallback-quota
                  >
                    {row.quota === undefined ? '—' : `${String(Math.round(row.quota.percent))}%`}
                  </span>
                  {/* Round 5 U5: one actions button per route (44 pt on touch), so the order changes without Alt+Arrow. */}
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        // Round 8 X7: the button names its route, so it reads apart from the next one.
                        aria-label={`Actions for fallback ${String(index + 1)}: ${row.model} on ${row.account}`}
                        className="dshx:size-7 dshx:shrink-0 dshx:text-muted-foreground dshx:data-[state=open]:bg-accent dshx:data-[state=open]:text-foreground dshx:pointer-coarse:size-11 dshx:pointer-coarse:justify-end dshx:pointer-coarse:pr-1.5"
                        data-model-fallback-actions
                        disabled={props.disabled}
                        size="icon-xs"
                        variant="ghost"
                      >
                        <EllipsisIcon aria-hidden="true" className="dshx:size-3.5" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="end"
                      // Round 7 W1: the menu is named by its route (the phone sheet shows it as its title), and in dark its
                      // border takes the strong step so it separates from the pane. Round 7 W10: on the phone it shares the picker sheet's
                      // surface.
                      aria-labelledby={`${listId}-actions-${String(index)}`}
                      className="dshx:dark:border-(--dshx-tone-6) dshx:in-[html[data-shell-phone-nav]]:bg-popover!"
                      // The trigger leaves with its route on Remove; the effect above places focus instead.
                      onCloseAutoFocus={event => {
                        if (focusAfterRemove.current !== null) event.preventDefault()
                      }}
                    >
                      <DropdownMenuLabel
                        // On the phone (where text-xs reads 13 px) the title starts on the rows' 16 px inset, 8 px above them.
                        className="dshx:hidden dshx:px-3 dshx:pt-0 dshx:pb-2 dshx:text-sm dshx:font-medium dshx:text-muted-foreground dshx:pointer-coarse:block dshx:pointer-coarse:pl-2 dshx:pointer-coarse:text-xs"
                        data-model-fallback-actions-title
                        id={`${listId}-actions-${String(index)}`}
                      >
                        {`Fallback ${String(index + 1)} · ${row.model} · ${row.tag}`}
                      </DropdownMenuLabel>
                      {index === 0 ? null : (
                        <DropdownMenuItem className={ACTION_ITEM} onSelect={() => moveTo(index, index - 1)}>
                          Move up
                        </DropdownMenuItem>
                      )}
                      {index === count - 1 ? null : (
                        <DropdownMenuItem className={ACTION_ITEM} onSelect={() => moveTo(index, index + 1)}>
                          Move down
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem className={REMOVE_ITEM} onSelect={() => removeAt(index)} variant="destructive">
                        Remove
                      </DropdownMenuItem>
                      {/* Round 8 X6: the phone sheet ends in a Cancel row after an 8 pt gap, as an iOS action sheet does.
                          Rendered only there, so desktop keyboard navigation never lands on a hidden item. */}
                      {/* Closing Y3: left-aligned like the actions, under a 1 px line, named for what it does. */}
                      {FallbackSheet.isPhone() ? (
                        <>
                          <DropdownMenuSeparator className="dshx:mx-0 dshx:mt-2 dshx:mb-0" data-model-fallback-actions-line />
                          <DropdownMenuItem aria-label="Cancel, close actions" data-model-fallback-actions-cancel>
                            Cancel
                          </DropdownMenuItem>
                        </>
                      ) : null}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </li>
              ))}
            </ol>
          )}

          {count === 0 ? null : (
            <div className="dshx:flex dshx:items-center dshx:gap-1 dshx:text-xs dshx:text-muted-foreground" data-model-fallback-policy>
              <span>After a fallback answers:</span>
              {/* Round 3 R15: a visible small select (with its chevron), not a word that changes when clicked. */}
              <Select
                disabled={props.disabled}
                onValueChange={value => {
                  const policy = FALLBACK_RETURN_POLICIES.find(candidate => candidate === value)
                  if (policy !== undefined) props.onPolicyChange(policy)
                }}
                value={props.returnPolicy}
              >
                <SelectTrigger
                  aria-label="After a fallback answers"
                  // Round 7 W6: 44 pt drawn on touch (the kit's small size set its height over the touch class).
                  className="dshx:h-7 dshx:gap-1 dshx:px-2 dshx:text-xs dshx:text-foreground dshx:pointer-coarse:h-11!"
                  data-model-fallback-policy-select
                  size="sm"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {FALLBACK_RETURN_POLICIES.map(policy => (
                    <SelectItem key={policy} value={policy}>
                      {RETURN_LABELS[policy]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {/* Add fallback is always the first action under the list, wherever the list ends. */}
          <div className="dshx:flex dshx:items-center dshx:justify-between dshx:gap-1" data-model-fallback-end>
            <Button
              className="dshx:h-7 dshx:gap-1 dshx:px-0! dshx:text-xs dshx:font-normal dshx:text-muted-foreground dshx:hover:bg-transparent dshx:hover:text-foreground dshx:pointer-coarse:h-11"
              data-model-fallback-add
              disabled={props.disabled || !props.canAdd}
              onClick={props.onAdd}
              size="xs"
              variant="ghost"
            >
              <PlusIcon aria-hidden="true" className="dshx:size-3.5" />
              Add fallback
            </Button>
            {props.threadChain ? (
              <Button
                className="dshx:h-7 dshx:shrink-0 dshx:px-2 dshx:text-xs dshx:font-normal dshx:text-muted-foreground dshx:pointer-coarse:h-11"
                data-model-fallback-reset
                disabled={props.disabled}
                onClick={props.onUseDefault}
                size="xs"
                variant="ghost"
              >
                Reset to default chain
              </Button>
            ) : null}
          </div>

          {props.error === null ? null : (
            <p className="dshx:px-2 dshx:text-xs dshx:text-destructive">{props.error} Try again, or reopen the picker to reload the chain.</p>
          )}
        </div>
      ) : null}
    </section>
  )
}

/**
 * The ordered routes the Host walks when this thread's model request fails under Priority distribution. The Host
 * owns the chain (AI Accounts runs the fail-over), so every edit is a Host write and the list renders what it stored.
 */
/** Round 8 X6: whether the menus here open as the phone shell's bottom sheets. */
export class FallbackSheet {
  static isPhone(): boolean {
    return typeof document !== 'undefined' && document.documentElement.hasAttribute('data-shell-phone-nav')
  }
}

/** A chain write as the Host settled it (round 7 W9). */
export type FallbackWrite =
  | { readonly ok: true; readonly chain: readonly { readonly provider: string; readonly model: string }[] }
  | { readonly ok: false; readonly error: string }

/**
 * Round 7 W9: a move or removal is announced once the Host confirms it, with the rank it confirmed; a refused write is
 * announced once (the visible error is not a live region) and focus goes back to the route's Actions button.
 */
export class FallbackEdits {
  static async move(input: {
    readonly row: Pick<FallbackRow, 'id' | 'model' | 'account'>
    readonly write: () => Promise<FallbackWrite>
    readonly announce: (text: string) => void
    readonly refocus: () => void
  }): Promise<void> {
    const result = await input.write()
    if (!result.ok) {
      input.announce(`Could not move ${input.row.model} on ${input.row.account}. ${result.error}`)
      input.refocus()
      return
    }
    const rank = result.chain.findIndex(route => `${route.provider}/${route.model}` === input.row.id)
    if (rank >= 0) input.announce(`${input.row.model} on ${input.row.account} is now fallback ${String(rank + 1)}`)
  }

  static async remove(input: {
    readonly row: Pick<FallbackRow, 'id' | 'model' | 'account'>
    readonly write: () => Promise<FallbackWrite>
    readonly announce: (text: string) => void
    readonly refocus: () => void
  }): Promise<void> {
    const result = await input.write()
    if (!result.ok) {
      input.announce(`Could not remove ${input.row.model} on ${input.row.account}. ${result.error}`)
      input.refocus()
      return
    }
    if (!result.chain.some(route => `${route.provider}/${route.model}` === input.row.id)) input.announce(`${input.row.model} on ${input.row.account} removed`)
  }
}

/** Round 7 W1: a keyboard-highlighted action draws the accent ring inside it (the kit's row highlight alone is faint). */
const ACTION_ITEM =
  'dshx:focus-visible:outline-2 dshx:focus-visible:-outline-offset-2 dshx:focus-visible:outline-solid dshx:focus-visible:outline-(--dsw-alias-state-business-primary)'
/**
 * Round 8 X8: Remove's keyboard ring is in its own destructive colour (its text's), over its wash, not the accent blue.
 * Important: the host's unlayered focus rule otherwise wins over a layered utility.
 */
const REMOVE_ITEM = 'dshx:focus-visible:outline-2 dshx:focus-visible:-outline-offset-2 dshx:focus-visible:outline-solid dshx:focus-visible:outline-current!'

/** Which route's Actions button takes focus after a removal (round 6 V7): the one now at its rank, else the last. */
export class FallbackFocus {
  static afterRemove(input: { readonly index: number; readonly count: number }): number {
    return input.count === 0 ? -1 : Math.min(input.index, input.count - 1)
  }
}

/** Where to scroll the details body so the opened Fallbacks editor shows whole (round 6 V2, round 7 W2, round 8 X1). */
export class FallbackReveal {
  /** A boundary's distance under the header line once snapped (the body's 12 px top fade sits above it). */
  static readonly HEADING_GAP = 12
  /** The body's bottom fade: a control must end above it. */
  static readonly BOTTOM_FADE = 8
  /** How long after opening the reveal follows the section's growth (the chain loading in). */
  static readonly SETTLE_MS = 1_500
  /** The rows and headings a scroll may land on. */
  static readonly BOUNDARIES =
    '[data-model-section-heading], [data-model-account], [data-model-account-single], [data-model-effort-options], [data-model-effort-help], [data-model-fast-row], [data-model-fallback-rung], [data-model-fallbacks-help], [data-model-fallback-policy], [data-model-fallback-end]'

  /**
   * The least scroll that shows the target whole (`below`: how far its bottom is under the body's fade) with a row or
   * heading boundary 12 px under the line; the end of the body when no boundary fits. Unchanged when it already shows.
   */
  static plan(input: { readonly scrollTop: number; readonly maxScroll: number; readonly below: number; readonly boundaries: readonly number[] }): number {
    if (input.below <= 0) return input.scrollTop
    const needed = input.scrollTop + input.below
    const snaps = input.boundaries
      .map(offset => Math.round(input.scrollTop + offset - FallbackReveal.HEADING_GAP))
      .filter(top => top >= needed && top <= input.maxScroll)
    return snaps.length > 0 ? Math.min(...snaps) : Math.min(input.maxScroll, Math.ceil(needed))
  }
}

export const FallbacksSection = (props: {
  readonly sessionId: string
  readonly groups: ModelDirectoryState['groups']
  readonly current: ModelSelection | null
  readonly busy: boolean
  readonly accountAccents: ReadonlyMap<string, AccountAccent>
  /** N2: each account's short tag ("CC2"), the one the status bar and AI Accounts show. */
  readonly accountBadges?: ReadonlyMap<string, string>
  readonly providerLabels: ReadonlyMap<string, string>
}) => {
  const api = useApi(aiAccountsModelFallbackApi)
  const state = useApiQuery(aiAccountsModelFallbackApi, 'state', { input: { sessionId: props.sessionId } })
  const usage = useApiQuery(aiAccountsApi, 'usage')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)

  // An older Host or a profile without AI Accounts has no fallback API; the picker works without it.
  const snapshot = state.data
  if (snapshot === undefined) return null

  const chain = snapshot.threadChain ?? snapshot.defaultChain
  const disabled = props.busy || pending

  const write = async (call: () => Promise<ModelFallbackSnapshot>): Promise<FallbackWrite> => {
    setPending(true)
    setError(null)
    try {
      const confirmed = await call()
      state.refetch()
      return { ok: true, chain: confirmed.threadChain ?? confirmed.defaultChain }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      setError(message)
      return { ok: false, error: message }
    } finally {
      setPending(false)
    }
  }

  const save = (next: readonly FallbackRoute[]): Promise<FallbackWrite> => write(() => api.setChain({ sessionId: props.sessionId, chain: [...next] }))
  const servingLabel = snapshot.active === null ? null : ModelPickerModel.fallbackLabel(props.groups, snapshot.active)
  const canAdd = props.current !== null && !chain.some(route => route.provider === props.current?.provider && route.model === props.current.model)
  const rows = chain.map((route): FallbackRow => {
    const label = ModelPickerModel.fallbackLabel(props.groups, route)
    const routeModel = props.groups.find(group => group.id === route.provider)?.models.find(model => model.id === route.model)
    return {
      id: `${route.provider}/${route.model}`,
      model: label.model,
      brand: routeModel === undefined ? undefined : ModelPickerModel.brandFor({ model: routeModel }),
      account: label.provider,
      tag: props.accountBadges?.get(route.provider) ?? ModelPickerModel.accountTag({ name: label.provider }),
      color: props.accountAccents.get(route.provider) ?? AccountColor.of({ instanceId: route.provider }),
      quota: ModelPickerModel.quota(usage.data?.cards.find(card => card.instanceId === route.provider)),
      serving: snapshot.active !== null && snapshot.active.provider === route.provider && snapshot.active.model === route.model,
    }
  })

  return (
    <FallbackList
      canAdd={canAdd}
      disabled={disabled}
      error={error}
      // A thread serving a fallback shows the chain open, so the Return control is in view.
      expanded={expanded || snapshot.active !== null}
      onAdd={() => {
        if (props.current !== null) save(ModelPickerModel.withFallback(chain, ModelPickerModel.fallbackFor(props.current)))
      }}
      onExpandedChange={setExpanded}
      onMove={(from, to) => save(ModelPickerModel.reorderedFallback(chain, from, to))}
      onRemove={index => save(ModelPickerModel.withoutFallback(chain, index))}
      onReturn={() => void write(() => api.returnToSelection({ sessionId: props.sessionId }))}
      onPolicyChange={returnPolicy => void write(() => api.setReturnPolicy({ returnPolicy }))}
      onUseDefault={() => void write(() => api.setChain({ sessionId: props.sessionId, chain: null }))}
      returnPolicy={snapshot.returnPolicy}
      rows={rows}
      serving={servingLabel === null ? null : `${servingLabel.model} · ${servingLabel.provider}`}
      threadChain={snapshot.threadChain !== null}
    />
  )
}
