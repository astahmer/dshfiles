/**
 * The composer's one mode chip (composer redesign b:v9yh): plan mode and file access in plain words, one popover with
 * both sections. It replaces the native file-access seat (`conversation.input.permission`, whose labels read
 * "Workspace Write") and the native plan chip (`conversation.input.plan`, a "Plan ×" exit button); the native plan
 * seat's occupant is shadowed, so agent-plan keeps drawing its pinned step beside it.
 *
 * Plan mode and file access are two Host settings with no combined API (docs/ade-ux §4.5): the chip reads the two
 * Session projections (`plan`, `permissions`) and writes each through its own supported command (`/plan`, `/plan off`,
 * `/permission <preset>`), the same commands the native controls and the slash menu run. The process permission
 * catalog comes from the same Remote the native picker reads (`permissionPresets.catalog`, re-read on
 * `permission-presets/catalog-changed`). On a new thread before its first message there is no Host Session to run
 * `/permission` in: a choice is staged on the draft (staged-access.ts) and applied once the Session exists, before the
 * first message is sent (unslop round ten R2).
 */
import { useEffect, useState, useSyncExternalStore, type JSX } from 'react'
import type { UseProjection } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-plan-mode/client'
import { RiskConfirmation } from '@deepseek-ai/dsh-client-ui-primitives'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@dshfiles/plugin-ui/components/ui/dropdown-menu'
import { ChevronDownIcon, EyeIcon, ListChecksIcon, PencilLineIcon, ShieldAlertIcon, ShieldCheckIcon, ShieldIcon } from '@dshfiles/plugin-ui/icons'
import { cn } from '@dshfiles/plugin-ui/lib/utils'
import { ModeChipCatalog, ModeChipModel, type ModeChipHost } from './mode-chip-model.ts'
import { StagedAccess, type StagedAccessStore } from './staged-access.ts'

const accessIcon = (value: string): JSX.Element => {
  const className = 'dshx:size-3.5 dshx:shrink-0'
  if (value === 'read-only') return <EyeIcon aria-hidden className={className} />
  if (value === 'workspace-write') return <PencilLineIcon aria-hidden className={className} />
  if (value === 'danger-full-access') return <ShieldAlertIcon aria-hidden className={className} />
  if (value === 'auto') return <ShieldCheckIcon aria-hidden className={className} />
  return <ShieldIcon aria-hidden className={className} />
}

export interface ModeChipProps {
  readonly sessionId: string
  readonly locked: boolean
  readonly useProjection: UseProjection
}

export const ModeChip = (
  props: ModeChipProps & { readonly host: ModeChipHost; readonly catalog: ModeChipCatalog; readonly staged?: StagedAccessStore },
): JSX.Element | null => {
  const stagedStore = props.staged ?? StagedAccess
  const selection = props.useProjection('permissions')
  const staged = useSyncExternalStore(
    stagedStore.subscribe,
    () => stagedStore.get(props.sessionId),
    () => stagedStore.get(props.sessionId),
  )
  const plan = props.useProjection('plan', value => (value === undefined ? undefined : value.pending ? !value.active : value.active))
  const catalog = useSyncExternalStore(props.catalog.subscribe, props.catalog.get, props.catalog.get)
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null)
  const [acknowledged, setAcknowledged] = useState(false)
  const readOnlyBeforeStart = selection === undefined
  useEffect(() => {
    if (props.locked && !readOnlyBeforeStart) {
      setOpen(false)
      setConfirm(null)
    }
  }, [props.locked, readOnlyBeforeStart])
  useEffect(() => {
    if (open) void props.catalog.refresh()
  }, [open, props.catalog])
  // A new thread has no `permissions` projection until its Host session exists, yet the Host already knows what it will
  // apply: the catalog's default. The chip shows it, so the new-thread bar and the thread say the same thing (b:gyk7).
  // A different choice before the first message is staged and shown in its place.
  const draftDefault = selection === undefined ? catalog?.defaultPreset : undefined
  const beforeStart = selection === undefined && draftDefault !== undefined
  const started = selection !== undefined
  // The Host Session exists now (the draft got its first content): apply what was staged before it did.
  useEffect(() => {
    if (!started || staged === undefined) return
    void stagedStore.apply(props.sessionId).then(failure => {
      if (failure !== null) setError(failure)
    })
  }, [started, staged, stagedStore, props.sessionId])
  // Neither setting composed on this Host: nothing to show. Plan mode alone still gets the chip, so it can be left.
  if (selection === undefined && draftDefault === undefined && plan === undefined) return null

  const current = selection === undefined ? (staged ?? draftDefault) : (pending ?? staged ?? selection.currentValue)
  const option = current === undefined ? undefined : catalog?.options.find(entry => entry.value === current)
  const planOn = plan === true
  const label =
    current === undefined ? (planOn ? 'Plan' : 'Standard') : ModeChipModel.chipLabel({ plan: planOn, access: ModeChipModel.accessLabel(current, option?.name) })
  const run = (line: string, optimistic?: string): void => {
    setError(null)
    if (optimistic !== undefined) setPending(optimistic)
    void props.host
      .run(props.sessionId, line)
      .then(failure => setError(failure))
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setPending(null))
  }
  const stage = (value: string): void => {
    setError(null)
    if (!stagedStore.stage(props.sessionId, value === draftDefault ? undefined : value)) setError('this browser did not keep the choice')
  }
  // A choice staged before the Session existed whose command failed is still what the next send applies first, so a new
  // choice replaces that stage (applied by the effect above and again by the send) instead of running beside it.
  const staging = beforeStart || (started && staged !== undefined)
  const commit = (value: string): void => {
    if (staging) stage(value)
    else run(`/permission ${value}`, value)
  }
  const chooseAccess = (value: string): void => {
    if (value === (staging ? current : selection?.currentValue)) return
    if (ModeChipModel.isRisky(value)) {
      setAcknowledged(false)
      setConfirm(value)
      return
    }
    commit(value)
  }
  const confirmation = confirm === 'auto' ? 'Auto review' : 'Full access'

  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            aria-label={`Access mode, current: ${label}`}
            className={cn(
              // Council round 10 C3: the value in ink at 500 like every chip in the bar, its glyphs in the secondary ink.
              'dshx-root dshx:h-7 dshx:min-w-0 dshx:max-w-56 dshx:shrink dshx:gap-1.5 dshx:px-2 dshx:text-xs dshx:font-medium dshx:text-foreground dshx:[&>svg]:text-muted-foreground dshx:data-[state=open]:bg-accent',
              // Compact bar: the chip keeps its words and stops shrinking, so the model name truncates first.
              'dshx:in-data-model-compact:shrink-0 dshx:in-data-model-icon:shrink',
            )}
            data-composer-mode-chip=""
            data-plan-mode={planOn ? 'on' : 'off'}
            data-access={current ?? 'none'}
            // Before the first message the seat is locked, but the menu stages the access the thread will start with.
            disabled={(props.locked && !beforeStart) || pending !== null}
            onMouseDown={event => event.preventDefault()}
            size="sm"
            type="button"
            variant="ghost"
          >
            {planOn || current === undefined ? <ListChecksIcon aria-hidden className="dshx:size-3.5 dshx:shrink-0" /> : accessIcon(current)}
            {/* Collapse order (DESIGN.md, unslop phone 6): the model name truncates before this label goes, because it says
                whether the agent may edit; the icon step of a very narrow pane and a phone bar too tight for it (the mark
                step's data-model-mark-tight, round five C1) drop it, and the accessible name stays. */}
            <span className="dshx:min-w-0 dshx:truncate dshx:in-data-model-icon:hidden dshx:in-data-model-mark-tight:hidden" data-composer-mode-label="">
              {label}
            </span>
            <ChevronDownIcon aria-hidden className="dshx:size-3 dshx:shrink-0 dshx:in-data-model-compact:hidden" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          aria-label="Mode and file access"
          className="dshx-root dshx:w-72"
          side="top"
          onCloseAutoFocus={event => event.preventDefault()}
        >
          {plan === undefined ? null : (
            <>
              <DropdownMenuLabel>Mode</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={planOn ? 'plan' : 'standard'} onValueChange={value => run(ModeChipModel.planLine(value === 'plan'))}>
                <DropdownMenuRadioItem value="standard" data-composer-mode-option="standard">
                  <ModeRow label="Standard" detail="Works on the task directly." />
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="plan" data-composer-mode-option="plan">
                  <ModeRow label="Plan" detail="Writes a plan first. Nothing changes until you approve it." />
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
              {current === undefined ? null : <DropdownMenuSeparator />}
            </>
          )}
          {current === undefined ? null : <DropdownMenuLabel>File access</DropdownMenuLabel>}
          {current === undefined ? null : catalog === null ? (
            <p className="dshx:px-2 dshx:py-1.5 dshx:text-xs dshx:text-muted-foreground">Loading the choices…</p>
          ) : (
            <DropdownMenuRadioGroup value={current} onValueChange={chooseAccess}>
              {catalog.options.map(entry => (
                <DropdownMenuRadioItem key={entry.value} value={entry.value} data-composer-access-option={entry.value}>
                  <ModeRow label={ModeChipModel.accessLabel(entry.value, entry.name)} detail={ModeChipModel.accessDetail(entry)} />
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          )}
          {beforeStart ? (
            <p className="dshx:px-2 dshx:py-1.5 dshx:text-xs dshx:text-muted-foreground" data-composer-access-note="">
              Applies when you send the first message.
            </p>
          ) : null}
          {error === null ? null : (
            <p className="dshx:px-2 dshx:py-1.5 dshx:text-xs dshx:text-destructive" role="status">
              Could not change it: {error}. Pick again, or type /permission in the composer.
            </p>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {confirm === null || current === undefined ? null : (
        <RiskConfirmation
          open
          title={`Turn on ${confirmation}?`}
          description={
            confirm === 'auto'
              ? 'A reviewer approves routine actions for the agent, so fewer actions stop to ask you. Use it only when you trust this task.'
              : 'The agent can change any file and run commands without asking, including sensitive operations. Use it only when you trust this task.'
          }
          acknowledgeLabel="I understand the risk and want to continue"
          cancelLabel="Cancel"
          closeLabel="Close"
          confirmLabel={`Turn on ${confirmation}`}
          acknowledged={acknowledged}
          disabled={props.locked && !beforeStart}
          onAcknowledgedChange={setAcknowledged}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            setConfirm(null)
            commit(confirm)
          }}
        />
      )}
    </>
  )
}

const ModeRow = (props: { readonly label: string; readonly detail: string | undefined }): JSX.Element => (
  <span className="dshx:flex dshx:min-w-0 dshx:flex-col dshx:gap-0.5">
    <span className="dshx:text-sm">{props.label}</span>
    {props.detail === undefined ? null : <span className="dshx:text-xs dshx:text-muted-foreground">{props.detail}</span>}
  </span>
)
