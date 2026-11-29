import { usePhoneThreadTool } from '@dshfiles/rich-composer/phone-thread-menu'
import { useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type JSX } from 'react'
import { Badge } from '@dshfiles/plugin-ui/components/ui/badge'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { Input } from '@dshfiles/plugin-ui/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@dshfiles/plugin-ui/components/ui/popover'
import { CrosshairIcon, SquareDashedIcon } from '@dshfiles/plugin-ui/icons'
import { useApi, useContract, usePlugin, useResource, type ComposerToolProps } from '@dshfiles/dshx/client'
import { ComposerBar, type ComposerBarPlacement } from '@dshfiles/rich-composer/composer-more'
import { retryOnceUnlessTimedOut, runHostRequest } from '@dshfiles/plugin-ui/lib/host-request'
import { useMachine } from '@dshfiles/plugin-ui/machine'
import { useMutation, useQuery, useQueryClient } from '@dshfiles/plugin-ui/query'
import { annotationsApi } from '../api.js'
import { INGEST_PATH } from '../limits.js'
import { formatAnnotationBlock } from '../draft.js'
import { annotationsListInput, annotationsListPollMs, annotationsListResource } from '../list-poll.js'
import type { Annotation } from '../schema.js'
import { staleAnnotations } from '../stale.js'
import { annotationsUi, useAnnotationsUi } from './state.js'
import { pairingMachine } from './pairing-machine.js'
import { PreviewDialog } from './preview-dialog.js'
import { noRowAction, rowActionReducer } from './row-action.js'
import { annotationsRequests, showsAnnotationsButton } from './composer-requests.js'

const noSubscription = (): (() => void) => () => undefined
const alwaysPinned = (): boolean => true

/** True while the composer owner keeps its More menu (the user did not pin the extras back into the bar). */
const useInMoreMenu = (): boolean => {
  const bar = useContract(ComposerBar)
  const placement: ComposerBarPlacement | undefined = bar.status === 'active' ? bar.value : undefined
  return !useSyncExternalStore(placement?.subscribe ?? noSubscription, placement?.pinned ?? alwaysPinned, placement?.pinned ?? alwaysPinned)
}

const selectorLabel = (annotation: Annotation): string => annotation.target.selector.split(' > ').slice(-1)[0] ?? annotation.target.tag

const statusVariant = (annotation: Annotation): 'default' | 'secondary' | 'outline' | 'destructive' => {
  if (annotation.status === 'stale') return 'destructive'
  if (annotation.severity === 'blocking') return 'destructive'
  if (annotation.status === 'acknowledged') return 'secondary'
  return 'outline'
}

const describeError = (error: unknown, fallback: string): string | null => {
  if (error === null || error === undefined) return null
  return error instanceof Error ? error.message : fallback
}

const pickFailureMessage = ({
  reason,
  noPage,
}: {
  readonly reason: 'cancelled' | 'timeout' | 'unavailable' | 'no-page'
  readonly noPage: string
}): string | null => {
  if (reason === 'no-page') return noPage
  if (reason === 'timeout') return 'The pick timed out. Click Pick again.'
  if (reason === 'cancelled') return null
  return 'Could not reach that tab. Pick again.'
}

export const AnnotationsAction = (props: ComposerToolProps): JSX.Element => {
  const api = useApi(annotationsApi)
  const plugin = usePlugin()
  const queryClient = useQueryClient()
  const { scope, scopeLabel, hold } = props
  const owner = useId()
  const ui = useAnnotationsUi()
  const [open, setOpen] = useState(false)
  const phoneTool = usePhoneThreadTool({
    id: '@dshfiles/annotations/picker',
    label: 'Annotations',
    icon: <CrosshairIcon />,
    opens: true,
    open: () => setOpen(true),
    active: open,
  })
  const [previewOpen, setPreviewOpen] = useState(false)
  const [pairing, sendPairing] = useMachine(pairingMachine)
  const [rowAction, dispatchRowAction] = useReducer(rowActionReducer, noRowAction)
  const checked = useRef(new Set<string>())

  useEffect(() => {
    annotationsUi.registerDraftWriter({ owner, insertText: props.insertText })
  }, [owner, props.insertText])
  useEffect(() => () => annotationsUi.release(owner), [owner, scope])

  // A layout effect: the popover moves focus out of the draft in its own effect, and a draft saving on blur must already be held.
  const working = open || previewOpen || (ui.owner === owner && (ui.pickMode || ui.picked !== null))
  useLayoutEffect(() => (working ? hold() : undefined), [hold, working])

  const list = useResource(annotationsApi, 'list', annotationsListInput({ scope }), {
    ...annotationsListResource,
    subscriberPollInterval: annotationsListPollMs(open),
  })
  const rows = useMemo(() => list.data?.annotations ?? [], [list.data])
  const count = rows.length
  const inMoreMenu = useInMoreMenu()
  const showButton = showsAnnotationsButton({ surface: props.surface, inMoreMenu, count, working })
  useEffect(() => annotationsRequests.on(scope, () => setOpen(true)), [scope])

  const intake = useQuery({
    queryKey: ['annotations', 'intake'],
    queryFn: ({ signal }) => runHostRequest({ signal, request: hostSignal => api.intake({ limit: 20 }, { signal: hostSignal }) }),
    enabled: open,
    refetchInterval: 6_000,
    retry: retryOnceUnlessTimedOut,
  })
  const attach = useMutation({
    mutationFn: async (ids: readonly string[]) => runHostRequest({ request: signal => api.attach({ sessionId: scope, ids: [...ids] }, { signal }) }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['annotations', 'intake'] })
      await refresh()
    },
  })
  const setupQuery = useQuery({
    queryKey: ['annotations', 'setup'],
    queryFn: ({ signal }) => runHostRequest({ signal, request: hostSignal => api.setup({}, { signal: hostSignal }) }),
    enabled: open,
    retry: 0,
  })
  const pairStatus = useQuery({
    queryKey: ['annotations', 'pair'],
    queryFn: ({ signal }) => runHostRequest({ signal, request: hostSignal => api.pair({ action: 'status' }, { signal: hostSignal }) }),
    enabled: open && pairing.matches('armed'),
    refetchInterval: 2_000,
    retry: 0,
  })
  useEffect(() => {
    if (pairing.matches('armed') && pairStatus.data?.pairedAt !== undefined) sendPairing({ type: 'paired' })
  }, [pairing, pairStatus.data, sendPairing])
  const armPairing = useMutation({
    mutationFn: async () => runHostRequest({ request: signal => api.pair({ action: 'arm' }, { signal }) }),
    onSuccess: () => sendPairing({ type: 'armed' }),
    onError: () => sendPairing({ type: 'arm.failed' }),
  })
  const chromeStatus = useQuery({
    queryKey: ['annotations', 'chrome'],
    queryFn: ({ signal }) => runHostRequest({ signal, request: hostSignal => api.chromeStatus({}, { signal: hostSignal }) }),
    enabled: open,
    refetchInterval: 5_000,
    retry: 0,
  })
  const launchChrome = useMutation({
    mutationFn: async () => runHostRequest({ request: signal => api.chromeLaunch({}, { signal }) }),
    onSuccess: () => void chromeStatus.refetch(),
  })
  const stopChrome = useMutation({
    mutationFn: async () => runHostRequest({ request: signal => api.chromeStop({}, { signal }) }),
    onSuccess: () => void chromeStatus.refetch(),
  })
  const pickInChrome = async ({ pageId, noPage }: { readonly pageId?: string; readonly noPage: string }) => {
    const result = await runHostRequest({ request: signal => api.chromePick(pageId === undefined ? {} : { pageId }, { signal }) })
    if (result.ok) return { target: result.target, point: result.point }
    const message = pickFailureMessage({ reason: result.reason, noPage })
    if (message === null) return null
    throw new Error(message)
  }
  const acceptPick = (picked: Awaited<ReturnType<typeof pickInChrome>>): void => {
    if (picked === null) return
    annotationsUi.pickedFrom({ scope, owner, picked: { target: picked.target, point: picked.point, mode: 'element' } })
  }
  const pickActiveTab = useMutation({
    mutationFn: () => pickInChrome({ noPage: 'No annotatable tab yet. Open a page in that window.' }),
    onSuccess: acceptPick,
  })
  const pickOnChrome = useMutation({
    mutationFn: (pageId: string) => pickInChrome({ pageId, noPage: 'That tab is gone. Refresh the list.' }),
    onSuccess: acceptPick,
  })
  const tokenQuery = useQuery({
    queryKey: ['annotations', 'token'],
    queryFn: ({ signal }) => runHostRequest({ signal, request: hostSignal => api.token({}, { signal: hostSignal }) }),
    enabled: false,
    retry: 0,
  })

  const refresh = async (): Promise<void> => {
    list.refetch()
  }

  const stale = useMutation({
    mutationFn: async (check: { readonly id: string; readonly revision: number; readonly reason: 'element-missing' | 'text-changed' | 'route-changed' }) =>
      runHostRequest({ request: signal => api.stale({ sessionId: scope, id: check.id, reason: check.reason }, { signal }) }),
    onSuccess: refresh,
  })

  const resolve = useMutation({
    mutationFn: async (annotation: Annotation) =>
      runHostRequest({ request: signal => api.resolve({ sessionId: scope, id: annotation.id, revision: annotation.revision }, { signal }) }),
    onSuccess: async () => {
      await refresh()
    },
  })

  const dismiss = useMutation({
    mutationFn: async ({ id, text }: { readonly id: string; readonly text: string }) =>
      runHostRequest({ request: signal => api.dismiss({ sessionId: scope, id, reason: text }, { signal }) }),
    onSuccess: async () => {
      dispatchRowAction({ type: 'settled' })
      await refresh()
    },
  })

  const sendReply = useMutation({
    mutationFn: async ({ id, body }: { readonly id: string; readonly body: string }) =>
      runHostRequest({ request: signal => api.reply({ sessionId: scope, id, body, role: 'human' }, { signal }) }),
    onSuccess: async () => {
      dispatchRowAction({ type: 'settled' })
      await refresh()
    },
  })

  useEffect(() => {
    const checks = staleAnnotations({ annotations: rows, scope: document, url: window.location.href })
    for (const check of checks) {
      const key = `${check.id}:${check.revision}`
      if (checked.current.has(key)) continue
      checked.current.add(key)
      stale.mutate(check)
    }
  }, [rows, stale])

  const actionErrors = [
    describeError(attach.error, 'Could not attach that annotation. Retry.'),
    describeError(armPairing.error, 'Could not open the pairing window. Retry.'),
    describeError(launchChrome.error, 'Could not start Chrome. Check its path in Settings, then retry.'),
    describeError(pickActiveTab.error, 'Could not pick in that tab. Pick again.'),
    describeError(pickOnChrome.error, 'Could not pick in that tab. Pick again.'),
    describeError(resolve.error, 'Could not resolve that annotation. Retry.'),
  ].filter((message): message is string => message !== null)

  const pick = ({ mode }: { readonly mode: 'element' | 'region' }): void => {
    setOpen(false)
    annotationsUi.beginPick({ scope, owner, mode })
  }

  const insert = (): void => {
    const block = formatAnnotationBlock({ annotations: rows })
    if (block.length === 0) return
    if (!props.insertText(block)) return
    setOpen(false)
  }

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        {showButton ? null : (
          // Opened from the composer's More menu or /annotate: an invisible anchor keeps the popover above the bar.
          <PopoverAnchor asChild>
            <span aria-hidden className="dshx:inline-block dshx:h-6 dshx:w-0" data-annotations-anchor="" />
          </PopoverAnchor>
        )}
        {showButton ? (
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label="Annotate an element"
              {...phoneTool.triggerProps}
              data-annotations-count={count}
              onMouseDown={event => event.preventDefault()}
              className="dshx-root dshx:relative dshx:gap-1 dshx:text-muted-foreground dshx:hover:text-foreground dshx:data-[state=open]:bg-accent"
            >
              <CrosshairIcon className="dshx:size-4" />
              {count === 0 ? null : inMoreMenu && props.surface === 'conversation' ? (
                // The conversation bar shows the tool only for open annotations: a quiet count chip, not a badge.
                <span className="dshx:text-xs dshx:font-medium dshx:tabular-nums">{count}</span>
              ) : (
                <span className="dshx:absolute dshx:-top-1 dshx:-right-1 dshx:rounded-full dshx:bg-primary dshx:px-1 dshx:text-2xs dshx:leading-4 dshx:text-primary-foreground">
                  {count}
                </span>
              )}
            </Button>
          </PopoverTrigger>
        ) : null}
        <PopoverContent
          onCloseAutoFocus={phoneTool.onCloseAutoFocus}
          align="start"
          side="top"
          className="dshx-root dshx:flex dshx:max-h-[460px] dshx:w-96 dshx:flex-col dshx:gap-0 dshx:p-0"
        >
          <div className="dshx:flex dshx:items-center dshx:justify-between dshx:gap-2 dshx:border-b dshx:px-3 dshx:py-2">
            <div>
              <h2 className="dshx:text-sm dshx:font-semibold">Annotations</h2>
              <p className="dshx:text-xs dshx:text-muted-foreground">{count === 0 ? `None yet in this ${scopeLabel}` : `${count} open`}</p>
            </div>
            <div className="dshx:flex dshx:items-center dshx:gap-1">
              <Button type="button" size="sm" variant="secondary" onClick={() => pick({ mode: 'element' })}>
                <CrosshairIcon className="dshx:size-3.5" /> Pick element
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => pick({ mode: 'region' })} aria-label="Draw an area">
                <SquareDashedIcon className="dshx:size-3.5" />
              </Button>
            </div>
          </div>
          {intake.data !== undefined && intake.data.items.length > 0 ? (
            <div className="dshx:flex dshx:flex-col dshx:gap-1 dshx:border-b dshx:px-3 dshx:py-2">
              <p className="dshx:text-2xs dshx:font-medium">From Chrome · {intake.data.items.length}</p>

              {intake.data.items.map(item => (
                <div key={item.id} className="dshx:flex dshx:items-center dshx:justify-between dshx:gap-2">
                  <span className="dshx:truncate dshx:text-2xs dshx:text-muted-foreground">
                    {item.draft.note.length === 0 ? item.draft.target.selector : item.draft.note}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    className="dshx:h-6 dshx:px-1.5 dshx:text-2xs"
                    disabled={attach.isPending}
                    onClick={() => attach.mutate([item.id])}
                  >
                    Add to this {scopeLabel}
                  </Button>
                </div>
              ))}
            </div>
          ) : null}
          <details className="dshx:border-b dshx:px-3 dshx:py-2">
            <summary className="dshx:cursor-pointer dshx:text-2xs dshx:text-muted-foreground">Chrome without an extension</summary>
            <p className="dshx:mt-1 dshx:text-2xs dshx:text-muted-foreground">
              A DSH-owned Chrome profile with a loopback debugging port. Nothing is installed and your daily Chrome is untouched.
            </p>
            <div className="dshx:mt-1 dshx:flex dshx:flex-wrap dshx:items-center dshx:gap-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={launchChrome.isPending || setupQuery.data?.chromePath === ''}
                onClick={() => launchChrome.mutate()}
              >
                {chromeStatus.data?.running === true ? 'Launch again' : 'Launch Chrome'}
              </Button>
              {chromeStatus.data?.running !== true ? null : (
                <>
                  <Button type="button" size="sm" variant="ghost" onClick={() => void chromeStatus.refetch()}>
                    Refresh tabs
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => stopChrome.mutate()}>
                    Stop
                  </Button>
                </>
              )}
            </div>
            <p className="dshx:mt-1 dshx:truncate dshx:font-mono dshx:text-2xs dshx:text-muted-foreground">
              {chromeStatus.data?.running === true ? chromeStatus.data.endpoint : 'not running'}
            </p>
            {setupQuery.data?.chromePath === '' ? (
              <p className="dshx:mt-1 dshx:text-2xs dshx:text-destructive">No Chrome found; set its path in Settings.</p>
            ) : null}
            {setupQuery.data?.pickActiveTab !== false && chromeStatus.data?.running === true ? (
              <div className="dshx:mt-1">
                <Button type="button" size="sm" disabled={pickActiveTab.isPending} onClick={() => pickActiveTab.mutate()}>
                  Pick on the active tab
                </Button>
              </div>
            ) : null}
            {setupQuery.data?.pickActiveTab !== false || chromeStatus.data === undefined || chromeStatus.data.pages.length === 0 ? null : (
              <ul className="dshx:mt-1 dshx:flex dshx:flex-col dshx:gap-1">
                {chromeStatus.data.pages.map(page => (
                  <li key={page.id} className="dshx:flex dshx:items-center dshx:justify-between dshx:gap-2">
                    <span className="dshx:truncate dshx:text-2xs">{page.title}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="dshx:h-6 dshx:px-1.5 dshx:text-2xs"
                      disabled={pickOnChrome.isPending}
                      onClick={() => pickOnChrome.mutate(page.id)}
                    >
                      Pick
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {pickOnChrome.isPending ? <p className="dshx:mt-1 dshx:text-2xs dshx:text-muted-foreground">Waiting for a click in that tab…</p> : null}
          </details>
          <details className="dshx:border-b dshx:px-3 dshx:py-2">
            <summary className="dshx:cursor-pointer dshx:text-2xs dshx:text-muted-foreground">Browser extension</summary>
            <p className="dshx:mt-1 dshx:text-2xs dshx:text-muted-foreground">Chrome cannot install an unpacked extension for you. Once per Chrome profile:</p>
            <ol className="dshx:mt-1 dshx:list-decimal dshx:space-y-1 dshx:pl-4 dshx:text-2xs">
              <li>
                In <code>chrome://extensions</code> with Developer mode on, drag this folder in:
                <div className="dshx:mt-0.5 dshx:flex dshx:items-center dshx:gap-1">
                  <code className="dshx:truncate dshx:font-mono dshx:text-2xs">{setupQuery.data?.extensionPath ?? '…'}</code>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="dshx:h-6 dshx:px-1.5 dshx:text-2xs"
                    onClick={() => void plugin.system.copy(setupQuery.data?.extensionPath ?? '')}
                  >
                    Copy
                  </Button>
                </div>
              </li>
              <li>
                Click <span className="dshx:font-medium">Pair extension</span> here, then <span className="dshx:font-medium">Pair with DSH</span> in the
                extension popup. No token to copy.
              </li>
            </ol>
            <div className="dshx:mt-1 dshx:flex dshx:items-center dshx:gap-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={armPairing.isPending}
                onClick={() => {
                  sendPairing({ type: 'arm' })
                  armPairing.mutate()
                }}
              >
                Pair extension
              </Button>
              {pairStatus.data?.pairedAt === undefined ? (
                pairing.matches('armed') ? (
                  <span className="dshx:text-2xs dshx:text-muted-foreground">Waiting for the extension…</span>
                ) : null
              ) : (
                <span className="dshx:text-2xs dshx:text-muted-foreground">Paired ✓</span>
              )}
            </div>
            <p className="dshx:mt-1 dshx:break-all dshx:font-mono dshx:text-2xs dshx:text-muted-foreground">
              {location.origin}
              {INGEST_PATH}
            </p>
            <details className="dshx:mt-1">
              <summary className="dshx:cursor-pointer dshx:text-2xs dshx:text-muted-foreground">Paste a token instead</summary>
              {tokenQuery.data === undefined ? (
                <Button type="button" size="sm" variant="ghost" className="dshx:h-6 dshx:px-1.5 dshx:text-2xs" onClick={() => void tokenQuery.refetch()}>
                  Show token
                </Button>
              ) : (
                <div className="dshx:flex dshx:items-center dshx:gap-1">
                  <code className="dshx:truncate dshx:font-mono dshx:text-2xs">{tokenQuery.data.token}</code>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="dshx:h-6 dshx:px-1.5 dshx:text-2xs"
                    onClick={() => void plugin.system.copy(tokenQuery.data?.token ?? '')}
                  >
                    Copy
                  </Button>
                </div>
              )}
            </details>
          </details>
          {actionErrors.length === 0 ? null : (
            <div className="dshx:border-b dshx:px-3 dshx:py-1">
              {actionErrors.map(message => (
                <p key={message} className="dshx:text-2xs dshx:text-destructive">
                  {message}
                </p>
              ))}
            </div>
          )}
          <div className="dshx:min-h-0 dshx:flex-1 dshx:overflow-y-auto">
            {rows.length === 0 ? (
              <p className="dshx:px-3 dshx:py-6 dshx:text-center dshx:text-xs dshx:text-muted-foreground">
                Pick an element, write a note, then add it to the draft.
              </p>
            ) : (
              <ul className="dshx:flex dshx:flex-col">
                {rows.map(annotation => (
                  <li key={annotation.id} className="dshx:flex dshx:flex-col dshx:gap-1 dshx:border-b dshx:px-3 dshx:py-2">
                    <div className="dshx:flex dshx:items-center dshx:gap-2">
                      <span className="dshx:truncate dshx:font-mono dshx:text-2xs">{selectorLabel(annotation)}</span>
                      <Badge variant={statusVariant(annotation)} className="dshx:text-2xs">
                        {annotation.status === 'stale' ? `stale · ${annotation.target.staleReason ?? 'changed'}` : (annotation.severity ?? annotation.status)}
                      </Badge>
                      {annotation.intent === undefined ? null : <span className="dshx:text-2xs dshx:text-muted-foreground">{annotation.intent}</span>}
                    </div>
                    {annotation.note.length === 0 ? null : <p className="dshx:line-clamp-2 dshx:text-xs dshx:text-muted-foreground">{annotation.note}</p>}
                    {annotation.target.source === undefined ? null : (
                      <p className="dshx:truncate dshx:font-mono dshx:text-2xs dshx:text-muted-foreground">
                        {annotation.target.source.file}:{annotation.target.source.line}
                      </p>
                    )}
                    {annotation.thread.length === 0 ? null : (
                      <ul className="dshx:flex dshx:flex-col dshx:gap-0.5">
                        {annotation.thread.slice(-2).map(message => (
                          <li key={message.id} className="dshx:truncate dshx:text-2xs dshx:text-muted-foreground">
                            <span className="dshx:font-medium">{message.role}</span>: {message.body}
                          </li>
                        ))}
                      </ul>
                    )}
                    {rowAction.kind === 'dismissing' && rowAction.id === annotation.id ? (
                      <div className="dshx:flex dshx:items-center dshx:gap-1">
                        <Input
                          autoFocus
                          value={rowAction.reason}
                          onChange={event => dispatchRowAction({ type: 'reason', reason: event.target.value })}
                          placeholder="Why dismiss it?"
                          className="dshx:h-7 dshx:text-xs"
                        />
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          disabled={rowAction.reason.trim().length === 0 || dismiss.isPending}
                          onClick={() => dismiss.mutate({ id: annotation.id, text: rowAction.reason.trim() })}
                        >
                          Dismiss
                        </Button>
                      </div>
                    ) : null}
                    {rowAction.kind === 'replying' && rowAction.id === annotation.id ? (
                      <div className="dshx:flex dshx:items-center dshx:gap-1">
                        <Input
                          autoFocus
                          value={rowAction.body}
                          onChange={event => dispatchRowAction({ type: 'body', body: event.target.value })}
                          placeholder="Reply to this annotation"
                          className="dshx:h-7 dshx:text-xs"
                        />
                        <Button
                          type="button"
                          size="sm"
                          disabled={rowAction.body.trim().length === 0 || sendReply.isPending}
                          onClick={() => sendReply.mutate({ id: annotation.id, body: rowAction.body.trim() })}
                        >
                          Reply
                        </Button>
                      </div>
                    ) : null}
                    <div className="dshx:flex dshx:items-center dshx:gap-1">
                      <Button type="button" size="sm" variant="ghost" className="dshx:h-6 dshx:px-1.5 dshx:text-2xs" onClick={() => resolve.mutate(annotation)}>
                        Resolve
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="dshx:h-6 dshx:px-1.5 dshx:text-2xs"
                        onClick={() => dispatchRowAction({ type: 'dismiss', id: annotation.id })}
                      >
                        Dismiss
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="dshx:h-6 dshx:px-1.5 dshx:text-2xs"
                        onClick={() => dispatchRowAction({ type: 'reply', id: annotation.id })}
                      >
                        Reply
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="dshx:flex dshx:items-center dshx:justify-end dshx:gap-2 dshx:border-t dshx:px-3 dshx:py-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setPreviewOpen(true)}>
              Preview HTML
            </Button>
            <Button type="button" size="sm" disabled={rows.length === 0} onClick={insert}>
              {rows.length === 0 ? 'Add to draft' : `Add ${rows.length} to draft`}
            </Button>
          </div>
        </PopoverContent>
      </Popover>
      <PreviewDialog open={previewOpen} onOpenChange={setPreviewOpen} scope={scope} />
    </>
  )
}
