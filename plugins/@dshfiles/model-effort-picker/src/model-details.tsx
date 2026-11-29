import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { ModelDirectoryState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { ModelSelection } from '@deepseek-ai/dsh-api-session-controller/types'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { ArrowLeftIcon, CheckIcon, ZapIcon } from '@dshfiles/plugin-ui/icons'
import { cn } from '@dshfiles/plugin-ui/lib/utils'
import type { AccountAccent } from '@dshfiles/ai-accounts/account-color'
import { AccountRows } from './account-rows.js'
import { ModelPickerModel, type InspectedRoute, type ModelQuota, type PriorityAccount } from './model-picker-model.js'
import { EffortControl } from './effort-control.js'
import { BrandMark } from './picker-atoms.js'

type CatalogGroup = ModelDirectoryState['groups'][number]

export type { InspectedRoute }

/** What the details pane hands its Fast mode slot: the route, and on a draft the staged value to show and change. */
export interface FastSlotInput {
  readonly provider: string
  readonly model: string
  readonly draft: { readonly value: boolean | undefined; readonly onChange: (enabled: boolean) => void } | null
}

/**
 * "Use ‹model›" (round 3 R1), or "Use this model" when the full label does not fit (round 4 T5): the full name is always
 * its accessible name. The button spans the sheet at 44 pt on touch.
 */
export const UseButton = (props: { readonly name: string; readonly busy: boolean; readonly onUse: () => void }) => {
  const label = useRef<HTMLSpanElement>(null)
  const [fits, setFits] = useState(true)
  useLayoutEffect(() => {
    const element = label.current
    if (element === null) return
    const measure = (): void => setFits(fitting => (fitting ? element.scrollWidth <= element.clientWidth + 1 : fitting))
    measure()
    const observer = new ResizeObserver(() => {
      setFits(true)
      requestAnimationFrame(measure)
    })
    observer.observe(element.parentElement ?? element)
    return () => observer.disconnect()
  }, [props.name])
  return (
    <Button
      aria-label={`Use ${props.name}`}
      className="dshx:h-8 dshx:min-w-0 dshx:max-w-full dshx:pointer-coarse:h-11 dshx:pointer-coarse:w-full"
      data-model-use-fits={fits || undefined}
      disabled={props.busy}
      onClick={props.onUse}
      type="button"
    >
      <span className="dshx:min-w-0 dshx:truncate" ref={label}>
        {fits ? `Use ${props.name}` : 'Use this model'}
      </span>
    </Button>
  )
}

export const ModelDetails = (props: {
  /** Round 8 X4: the title's id, which names the details group. */
  readonly titleId?: string
  /** Round 8 X9: Fast mode is on for this route: the bolt follows the title, as on the row and the trigger. */
  readonly fastOn?: boolean
  readonly inspected: InspectedRoute | null
  readonly groups: readonly CatalogGroup[]
  readonly current: ModelSelection | null
  readonly busy: boolean
  readonly error: string | null
  readonly accountAccents: ReadonlyMap<string, AccountAccent>
  readonly providerLabels: ReadonlyMap<string, string>
  /** ai-accounts' accounts in priority order (round 4 T13). */
  readonly priorityAccounts?: readonly PriorityAccount[] | undefined
  /** What is left on each account (b:16yr): the list shows one row per model, so the account is chosen here. */
  readonly quotas: ReadonlyMap<string, ModelQuota>
  readonly onBack: () => void
  /** Unused since round 3 R17: the picker draws one Close for the whole surface, last in the Tab order. */
  readonly onClose?: () => void
  readonly onRetry: () => void
  readonly onInspect: (route: InspectedRoute) => void
  /** Applies a change to the thread's own model in place. */
  readonly onSelect: (selection: ModelSelection) => void
  /** Commits a draft: the staged account and effort, then the staged Fast mode when one was chosen. */
  readonly onUse: (selection: ModelSelection, fast: boolean | undefined) => void
  /** The Fast mode control for the inspected route; hooks live with the caller so this pane renders without a Host. */
  readonly fast?: ((input: FastSlotInput) => ReactNode) | undefined
  /** The thread's fallback chain; shown only on the thread's own model (a draft has no chain of its own). */
  readonly fallbacks?: ReactNode
}) => {
  const [scrolled, setScrolled] = useState(false)
  const group = props.inspected === null ? undefined : props.groups.find(candidate => candidate.id === props.inspected?.provider)
  const model = group?.models.find(candidate => candidate.id === props.inspected?.model)
  const draft = ModelPickerModel.isDraft({ inspected: props.inspected, current: props.current })
  const efforts = model?.reasoning?.efforts ?? []
  // A draft stages its effort and Fast mode here; nothing reaches the thread until Use.
  const [stagedEffort, setStagedEffort] = useState<{ readonly value: string | undefined } | null>(null)
  const [stagedFast, setStagedFast] = useState<boolean | undefined>(undefined)
  useEffect(() => {
    setStagedEffort(null)
    setStagedFast(undefined)
  }, [model?.id])
  // Truthful (C1): the thread's own model shows the effort it chose, or the provider default when it chose none; a draft
  // shows what Use would commit.
  const selectedEffort = draft ? (stagedEffort === null ? model?.reasoning?.defaultEffort : stagedEffort.value) : props.current?.reasoningEffort

  const name = group === undefined || model === undefined ? undefined : ModelPickerModel.displayName({ group, model })
  const accounts = model === undefined ? [] : props.groups.filter(candidate => candidate.models.some(entry => entry.id === model.id))

  /** Effort: staged on a draft, applied in place on the thread's model, never a model switch. */
  const changeEffort = (reasoningEffort: string | undefined): void => {
    if (props.inspected === null) return
    const change = ModelPickerModel.detailsChange({ inspected: props.inspected, current: props.current, groups: props.groups, change: { reasoningEffort } })
    if (change.kind === 'stage') setStagedEffort({ value: reasoningEffort })
    else if (!props.busy) props.onSelect(change.selection)
  }

  const changeAccount = (account: CatalogGroup): void => {
    if (props.inspected === null || model === undefined) return
    props.onInspect({ model: model.id, provider: account.id })
    const change = ModelPickerModel.detailsChange({
      inspected: props.inspected,
      current: props.current,
      groups: props.groups,
      change: { provider: account.id },
    })
    if (change.kind === 'apply') props.onSelect(change.selection)
  }

  const use = (): void => {
    if (props.inspected === null || model === undefined) return
    props.onUse(ModelPickerModel.draftSelection({ inspected: props.inspected, model, stagedEffort }), stagedFast)
  }

  return (
    <section
      aria-label="Model details"
      className="dshx:flex dshx:min-h-0 dshx:w-full dshx:min-w-0 dshx:flex-1 dshx:flex-col"
      data-model-details-draft={draft || undefined}
    >
      <header
        // Round 4 T10: a hairline under the header once the body scrolls under it (kept transparent at rest, so nothing moves).
        className="dshx:flex dshx:min-w-0 dshx:shrink-0 dshx:items-start dshx:gap-1.5 dshx:border-b dshx:border-transparent dshx:pr-7 dshx:pb-1.5 dshx:data-[scrolled]:border-border dshx:pointer-coarse:pr-12 dshx:@max-pane-compact:min-h-12"
        data-model-details-header
        data-scrolled={scrolled || undefined}
      >
        <button
          aria-label={draft ? 'Back to the model in use' : 'Back to models'}
          className={cn(
            // Round 7 W3: Back always holds its slot on desktop (invisible without a draft), so the mark and title never jump;
            // with a mouse it sits on the title's first line. Round 8 X3: a 20 px box centred on the account dots, 1 px
            // before the mark, so the mark and title start on the account-name column with no empty indent.
            'dshx:flex dshx:size-6 dshx:pointer-fine:-mt-0.5 dshx:pointer-fine:ml-0.5 dshx:pointer-fine:-mr-1.25 dshx:pointer-fine:size-5 dshx:pointer-coarse:size-11 dshx:pointer-coarse:-ml-2 dshx:pointer-coarse:justify-start dshx:pointer-coarse:pl-2 dshx:shrink-0 dshx:items-center dshx:justify-center dshx:rounded dshx:text-muted-foreground dshx:outline-none dshx:hover:bg-muted dshx:hover:text-foreground dshx:focus-visible:ring-2 dshx:focus-visible:ring-ring',
            !draft && 'dshx:invisible dshx:@max-pane-compact:visible',
          )}
          data-model-details-back
          onClick={props.onBack}
          type="button"
        >
          <ArrowLeftIcon aria-hidden="true" className="dshx:size-4" />
        </button>
        {name === undefined || group === undefined || model === undefined ? (
          <p className="dshx:flex-1 dshx:text-sm dshx:font-medium dshx:text-muted-foreground" id={props.titleId}>
            Pick a model
          </p>
        ) : (
          <>
            {/* Round 6 V5: on the phone the mark sits 16 px into Back's 44 pt box (taps pass through it to Back), so it
                follows the arrow 11 px later instead of after the whole box. */}
            <BrandMark
              brand={ModelPickerModel.brandFor({ model })}
              className="dshx:pointer-events-none dshx:size-[18px] dshx:pointer-coarse:mt-[13px] dshx:pointer-coarse:@max-pane-compact:-ml-4"
              name={name}
            />
            {/* N1: the model on its own line (15 px (text-heading) / 600, up to two lines), the service and account below it. */}
            {/* Round 3 R13: on touch the title first line centres on the 44 pt Back and Close boxes beside it. */}
            <span className="dshx:flex dshx:min-w-0 dshx:flex-1 dshx:flex-col dshx:gap-0.5 dshx:pointer-coarse:pt-[13.5px]">
              <span className="dshx:flex dshx:min-w-0 dshx:items-start dshx:gap-1">
                <h2
                  className="dshx:line-clamp-2 dshx:text-heading dshx:leading-tight dshx:font-semibold dshx:break-words"
                  data-model-picker-current
                  id={props.titleId}
                >
                  {name}
                </h2>
                {props.fastOn === true ? (
                  <ZapIcon
                    aria-label="Fast mode on"
                    className="dshx:mt-0.5 dshx:size-3.5 dshx:shrink-0 dshx:text-foreground"
                    data-model-details-fast-on
                    role="img"
                  />
                ) : null}
              </span>
              {/* Round 8 X2: on the phone the status shares the account's line, so the sections below keep a row of room. */}
              <span
                className="dshx:flex dshx:min-w-0 dshx:flex-col dshx:gap-0.5 dshx:@max-pane-compact:flex-row dshx:@max-pane-compact:items-baseline dshx:@max-pane-compact:gap-2"
                data-model-details-subline
              >
                <span className="dshx:truncate dshx:text-xs dshx:text-muted-foreground" data-model-details-route>
                  {/* Round 3 R18: the account name already names its service ("Command Code 1"). */}
                  {group.name}
                </span>
                {/* Round 3 R11: the header says whether the thread uses this model. */}
                {draft ? (
                  <span className="dshx:text-2xs dshx:text-muted-foreground" data-model-details-draft-caption>
                    Inspecting · not in use
                  </span>
                ) : (
                  <span className="dshx:flex dshx:items-center dshx:gap-1 dshx:text-2xs dshx:font-medium dshx:text-foreground" data-model-details-in-use>
                    <CheckIcon aria-hidden="true" className="dshx:size-3" />
                    In use
                  </span>
                )}
              </span>
            </span>
          </>
        )}
      </header>

      <div
        // Round 5 U10, round 7 W2: an 8 px top inset; once scrolled, a 12 px top fade under the hairline, and the reveal
        // lands a section heading below it (fallbacks-section.tsx), so no row is cut in half there.
        // Round 6 V1: on touch no scrollbar takes width (as on an iPhone), so a scrolling body is as wide as a still one.
        className="dshx:min-h-0 dshx:flex-1 dshx:pointer-fine:flex-initial dshx:overflow-y-auto dshx:[overflow-x:clip] dshx:pt-2 dshx:pb-2 dshx:pointer-fine:pt-3 dshx:[scroll-padding-top:12px] dshx:[mask-image:linear-gradient(to_bottom,transparent,black_8px,black_calc(100%-8px),transparent)] dshx:data-[scrolled]:[mask-image:linear-gradient(to_bottom,transparent,black_12px,black_calc(100%-8px),transparent)] dshx:pointer-coarse:[scrollbar-width:none] dshx:pointer-coarse:[&::-webkit-scrollbar]:hidden"
        data-model-details-body
        data-scrolled={scrolled || undefined}
        onScroll={event => setScrolled(event.currentTarget.scrollTop > 0)}
      >
        {/* Round 5 U6: with no model chosen, one line says what to do; nothing else (no fallbacks) until one is. */}
        {model === undefined ? (
          <p className="dshx:mt-2 dshx:text-xs dshx:text-muted-foreground" data-model-details-none>
            Choose a model in the list to see its accounts and reasoning effort.
          </p>
        ) : (
          <AccountRows
            accents={props.accountAccents}
            accounts={accounts}
            onChoose={accountId => {
              const account = accounts.find(candidate => candidate.id === accountId)
              if (account !== undefined) changeAccount(account)
            }}
            defaultId={
              model === undefined || group === undefined
                ? undefined
                : ModelPickerModel.defaultAccountFor({ groups: props.groups, model: model.id, provider: group.id, accounts: props.priorityAccounts })?.id
            }
            quotas={props.quotas}
            selected={group?.id}
          />
        )}

        {props.error === null ? null : (
          <div
            className="dshx:mt-2 dshx:flex dshx:items-center dshx:justify-between dshx:gap-2 dshx:rounded-md dshx:border dshx:border-destructive/30 dshx:bg-destructive/10 dshx:px-2 dshx:py-1.5"
            role="alert"
          >
            <p className="dshx:min-w-0 dshx:text-2xs dshx:text-destructive">{props.error}</p>
            <Button className="dshx:pointer-coarse:h-11" onClick={props.onRetry} size="xs" variant="outline">
              Retry
            </Button>
          </div>
        )}

        {model === undefined || props.inspected === null ? null : (
          <EffortControl efforts={efforts} onChange={changeEffort} selected={selectedEffort} staged={draft} />
        )}

        {group !== undefined && model !== undefined && props.fast !== undefined
          ? props.fast({ provider: group.id, model: model.id, draft: draft ? { value: stagedFast, onChange: setStagedFast } : null })
          : null}

        {draft || model === undefined ? null : props.fallbacks}
      </div>

      {draft && name !== undefined ? (
        <footer className="dshx:mt-2 dshx:pointer-fine:mt-4 dshx:flex dshx:min-w-0 dshx:shrink-0 dshx:justify-end" data-model-details-use>
          {/* Closing Y7: with a mouse the body shrinks to its content, so Use follows the last control 24 px below it and
              sits at the foot only when the body scrolls. */}
          {/* Round 3 R1: the button never leaves the sheet. It truncates a long name (the full name is its accessible
              name) and spans the sheet at 44 pt on touch. */}
          <UseButton busy={props.busy} name={name} onUse={use} />
        </footer>
      ) : null}
    </section>
  )
}
