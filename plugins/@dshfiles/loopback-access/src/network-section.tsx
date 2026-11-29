import { useApi } from '@dshfiles/dshx/client'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@dshfiles/plugin-ui/components/ui/collapsible'
import { Combobox, type ComboboxOption } from '@dshfiles/plugin-ui/components/ui/combobox'
import { Input } from '@dshfiles/plugin-ui/components/ui/input'
import { Switch } from '@dshfiles/plugin-ui/components/ui/switch'
import { fieldErrorMessages, revalidateLogic, useAppForm } from '@dshfiles/plugin-ui/form'
import { ChevronRightIcon } from '@dshfiles/plugin-ui/icons'
import { cn } from '@dshfiles/plugin-ui/lib/utils'
import { errorMessage, useMutation, useQuery, useQueryClient } from '@dshfiles/plugin-ui/query'
import * as Schema from 'effect/Schema'
import { useId, useRef, useState, type ReactNode } from 'react'
import { loopbackAccessApi } from './api.js'
import type { NetworkTranslate } from './locales.js'
import { decodeNetworkSnapshot, networkFormSchema, type NetworkForm, type NetworkSnapshot } from './network-api.js'

const networkQueryKey = ['loopback-access', 'network'] as const

type NetworkSaveInput = NetworkForm & { readonly expectedRevision: number }

const networkDraft = (preferences: NetworkForm) => ({
  lanEnabled: preferences.lanEnabled,
  bindAddress: preferences.bindAddress,
  port: String(preferences.port),
})

/** One setting in the Settings row grammar every section uses: its label and line on the left, the control on the right. */
const Row = (props: { readonly label: string; readonly hint: string; readonly htmlFor: string; readonly children: ReactNode }): JSX.Element => (
  <div className="dshx:flex dshx:min-w-0 dshx:items-start dshx:justify-between dshx:gap-6 dshx:py-3.5 dshx:settings-row dshx:@max-pane-narrow:flex-col dshx:@max-pane-narrow:gap-2">
    <div className="dshx:flex dshx:min-w-0 dshx:flex-1 dshx:flex-col dshx:gap-1">
      <label className="dshx:settings-label" htmlFor={props.htmlFor}>
        {props.label}
      </label>
      <p className="dshx:m-0 dshx:settings-description">{props.hint}</p>
    </div>
    {props.children}
  </div>
)

/**
 * Network access saves each change as it is made, as every other Settings section does: the switch, the address and the
 * port (on Enter or when the field is left). Turning LAN access on waits for an address when none is chosen. A save is
 * staged for the next launch; the current connection never changes. Status refreshes never replace this mounted form's
 * draft or its optimistic-concurrency baseline.
 */
export const NetworkPreferences = (props: {
  readonly snapshot: NetworkSnapshot
  readonly t: NetworkTranslate
  readonly save: (input: NetworkSaveInput) => Promise<NetworkSnapshot>
  readonly unavailable?: boolean
}): JSX.Element => {
  const { snapshot, t } = props
  const id = useId()
  const revision = useRef(snapshot.revision)
  const [initial, setInitial] = useState(() => networkDraft(snapshot.saved))
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const save = useMutation({ mutationFn: (input: NetworkSaveInput) => props.save(input) })
  const readOnly = !snapshot.writable || snapshot.integration !== 'managed' || props.unavailable === true
  const disabled = readOnly || save.isPending
  const available = (address: string | null): boolean => snapshot.addresses.some(item => item.address === address)
  const draftSchema = Schema.Struct({
    lanEnabled: networkFormSchema.fields.lanEnabled,
    bindAddress: networkFormSchema.fields.bindAddress,
    port: Schema.String.check(Schema.makeFilter((value: string) => (/^\d+$/u.test(value) && Number(value) <= 65_535 ? undefined : t('invalidPort')))),
  }).check(
    Schema.makeFilter((value: { readonly lanEnabled: boolean; readonly bindAddress: string | null }) =>
      value.lanEnabled && !available(value.bindAddress) ? { path: ['bindAddress'], issue: t('addressRequired') } : undefined,
    ),
  )
  const draftValidator = Schema.toStandardSchemaV1(draftSchema)
  const form = useAppForm({
    defaultValues: initial,
    validationLogic: revalidateLogic({ mode: 'submit', modeAfterSubmission: 'change' }),
    validators: { onDynamic: draftValidator },
    onSubmit: async ({ value, formApi }) => {
      try {
        const result = await save.mutateAsync({
          ...value,
          // Older Hosts require this wire field; it is no longer an editable preference.
          localhostEnabled: true,
          port: Number(value.port),
          expectedRevision: revision.current,
        })
        revision.current = result.revision
        const next = networkDraft(result.saved)
        setInitial(next)
        formApi.reset(next)
      } catch {
        // The mutation owns and renders this failure; keep the user's draft for correction/retry.
      }
    },
  })
  const commit = (): void => {
    if (!disabled) void form.handleSubmit()
  }
  const options: ComboboxOption[] = Array.from(
    new Map(
      snapshot.addresses.map(item => [
        item.address,
        {
          value: item.address,
          label: `${item.interfaceName} · ${item.address}`,
          keywords: [item.interfaceName, item.address, item.family],
        },
      ]),
    ).values(),
  )

  return (
    <div className="dshx:flex dshx:min-w-0 dshx:flex-col dshx:gap-4">
      {snapshot.integration === 'unsupported' ? (
        <p role="status" className="dshx:m-0 dshx:text-sm dshx:text-muted-foreground">
          {snapshot.unavailableReason ?? t('unsupported')}
        </p>
      ) : null}
      {!snapshot.writable && snapshot.integration !== 'unsupported' ? (
        <p role="status" className="dshx:m-0 dshx:text-sm dshx:text-muted-foreground">
          {t('readOnly')}
        </p>
      ) : null}
      {snapshot.integration === 'needs-setup' ? <p className="dshx:m-0 dshx:text-xs dshx:text-muted-foreground">{t('setup')}</p> : null}
      {snapshot.cliOverrides.host !== null || snapshot.cliOverrides.port !== null ? (
        <div role="status" className="dshx:rounded-lg dshx:border dshx:border-border dshx:bg-muted dshx:p-3 dshx:text-xs">
          <p className="dshx:m-0">{t('cliOverride')}</p>
          {snapshot.cliOverrides.host !== null ? (
            <p className="dshx:m-0 dshx:mt-1 dshx:break-all">
              {t('hostOverride')}: {snapshot.cliOverrides.host}
            </p>
          ) : null}
          {snapshot.cliOverrides.port !== null ? (
            <p className="dshx:m-0 dshx:mt-1">
              {t('portOverride')}: {snapshot.cliOverrides.port}
            </p>
          ) : null}
        </div>
      ) : null}
      <form
        aria-busy={save.isPending ? true : undefined}
        noValidate
        onSubmit={event => {
          event.preventDefault()
          commit()
        }}
      >
        <fieldset disabled={readOnly} className="dshx:m-0 dshx:flex dshx:min-w-0 dshx:flex-col dshx:border-0 dshx:p-0">
          <form.Field name="lanEnabled">
            {field => (
              <Row htmlFor={`${id}-lan`} label={t('lanEnabled')} hint={t('lanHint')}>
                <Switch
                  id={`${id}-lan`}
                  aria-label={t('lanEnabled')}
                  checked={field.state.value}
                  disabled={disabled}
                  onCheckedChange={enabled => {
                    field.handleChange(enabled)
                    save.reset()
                    // On with no usable address waits for one; the address picker below saves both.
                    if (!enabled || available(form.getFieldValue('bindAddress'))) commit()
                  }}
                />
              </Row>
            )}
          </form.Field>
          <form.Subscribe selector={state => state.values.lanEnabled}>
            {lanEnabled =>
              lanEnabled ? (
                <form.Field name="bindAddress">
                  {field => {
                    const choices =
                      field.state.value === null || options.some(item => item.value === field.state.value)
                        ? options
                        : [{ value: field.state.value, label: `${t('missingAddress')} · ${field.state.value}`, disabled: true }, ...options]
                    const errors = fieldErrorMessages(field.state.meta.errors)
                    return (
                      <div className="dshx:flex dshx:min-w-0 dshx:flex-col dshx:gap-2 dshx:py-3.5 dshx:settings-row">
                        <span className="dshx:settings-label">{t('bindAddress')}</span>
                        <Combobox
                          label={t('bindAddress')}
                          value={field.state.value ?? ''}
                          options={choices}
                          disabled={disabled}
                          placeholder={t('chooseAddress')}
                          searchLabel={t('addressSearch')}
                          searchPlaceholder={t('addressSearch')}
                          emptyLabel={t('noAddresses')}
                          matchTriggerWidth
                          onValueChange={value => {
                            field.handleChange(value)
                            save.reset()
                            commit()
                          }}
                        />
                        {errors.length > 0 ? (
                          <p role="alert" className="dshx:m-0 dshx:text-xs dshx:text-destructive">
                            {errors.join(' ')}
                          </p>
                        ) : (
                          <p className="dshx:m-0 dshx:settings-description">{t('addressHint')}</p>
                        )}
                      </div>
                    )
                  }}
                </form.Field>
              ) : null
            }
          </form.Subscribe>
          {/* The kit's Advanced fold, as every Settings section draws it (no native disclosure triangle). */}
          <Collapsible className="dshx:flex dshx:flex-col" onOpenChange={setAdvancedOpen} open={advancedOpen}>
            <CollapsibleTrigger asChild>
              <Button
                className="dshx:-ml-2 dshx:mt-1 dshx:self-start dshx:text-muted-foreground"
                data-settings-advanced=""
                size="sm"
                type="button"
                variant="ghost"
              >
                <ChevronRightIcon className={cn('dshx:transition-transform', advancedOpen && 'dshx:rotate-90')} />
                {t('advanced')}
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="dshx:flex dshx:flex-col">
              <form.Field name="port">
                {field => {
                  const errors = fieldErrorMessages(field.state.meta.errors)
                  return (
                    <Row htmlFor={`${id}-port`} label={t('port')} hint={t('portHint')}>
                      <div className="dshx:flex dshx:flex-col dshx:items-end dshx:gap-1 dshx:@max-pane-narrow:items-start">
                        <Input
                          id={`${id}-port`}
                          aria-label={t('port')}
                          aria-invalid={errors.length > 0}
                          className="dshx:w-28 dshx:max-w-full dshx:text-right dshx:font-mono! dshx:tabular-nums"
                          inputMode="numeric"
                          value={field.state.value}
                          disabled={disabled}
                          onBlur={() => {
                            field.handleBlur()
                            if (field.state.value !== initial.port) commit()
                          }}
                          onChange={event => {
                            field.handleChange(event.currentTarget.value)
                            save.reset()
                          }}
                          onKeyDown={event => {
                            if (event.key === 'Enter') {
                              event.preventDefault()
                              commit()
                            }
                          }}
                        />
                        {errors.length > 0 ? (
                          <p role="alert" className="dshx:m-0 dshx:text-xs dshx:text-destructive">
                            {errors.join(' ')}
                          </p>
                        ) : null}
                      </div>
                    </Row>
                  )
                }}
              </form.Field>
            </CollapsibleContent>
          </Collapsible>
          {save.isPending ? (
            <p role="status" className="dshx:m-0 dshx:mt-2 dshx:text-xs dshx:text-muted-foreground">
              {t('saving')}
            </p>
          ) : null}
          {save.isError ? (
            <p role="alert" className="dshx:m-0 dshx:mt-2 dshx:text-sm dshx:text-destructive">
              {errorMessage(save.error, t('saveFailed'))}
            </p>
          ) : null}
          {save.isSuccess ? (
            <p role="status" className="dshx:m-0 dshx:mt-2 dshx:text-xs dshx:text-muted-foreground">
              {t('saved')}
            </p>
          ) : null}
        </fieldset>
      </form>
      <section aria-label={t('currentUrls')} className="dshx:min-w-0 dshx:rounded-lg dshx:border dshx:border-border dshx:p-4">
        <h3 className="dshx:m-0 dshx:text-sm dshx:font-medium">{t('currentUrls')}</h3>
        <p className="dshx:m-0 dshx:mt-1 dshx:break-words dshx:text-xs dshx:text-muted-foreground">
          {t('currentListener')}: {snapshot.active.host} · {snapshot.active.port}
        </p>
        <ul className="dshx:m-0 dshx:mt-2 dshx:flex dshx:list-none dshx:flex-col dshx:gap-1 dshx:p-0">
          {snapshot.active.urls.map(url => (
            <li key={url} className="dshx:min-w-0 dshx:break-all dshx:text-xs">
              <code>{url}</code>
            </li>
          ))}
        </ul>
        <p role="status" className="dshx:m-0 dshx:mt-3 dshx:text-xs dshx:text-muted-foreground">
          {t(snapshot.pendingRestart ? 'pendingRestart' : 'active')}
        </p>
      </section>
    </div>
  )
}

export const NetworkSection = (props: { readonly t: NetworkTranslate }): JSX.Element => {
  const api = useApi(loopbackAccessApi)
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: networkQueryKey,
    retry: false,
    queryFn: async ({ signal }) => decodeNetworkSnapshot(await api.network(undefined, { signal })),
  })
  return (
    <section className="dshx-root dshx:@container dshx:flex dshx:w-full dshx:min-w-0 dshx:flex-col dshx:gap-4">
      <header>
        <h2 className="dshx:m-0 dshx:text-lg dshx:font-semibold">{props.t('networkAccess')}</h2>
        <p className="dshx:m-0 dshx:mt-1 dshx:text-sm dshx:text-muted-foreground">{props.t('description')}</p>
      </header>
      {query.isPending ? (
        <p role="status" className="dshx:m-0 dshx:text-sm dshx:text-muted-foreground">
          {props.t('loading')}
        </p>
      ) : null}
      {query.isError ? (
        <div role="alert" className="dshx:flex dshx:flex-col dshx:items-start dshx:gap-2 dshx:text-sm dshx:text-muted-foreground">
          <p className="dshx:m-0">{props.t('unavailable')}</p>
          <Button type="button" size="sm" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>
            {props.t('retry')}
          </Button>
        </div>
      ) : null}
      {query.data === undefined ? null : (
        <NetworkPreferences
          t={props.t}
          snapshot={query.data}
          unavailable={query.isError}
          save={async input => {
            const snapshot = decodeNetworkSnapshot(await api.saveNetwork(input))
            queryClient.setQueryData(networkQueryKey, snapshot)
            return snapshot
          }}
        />
      )}
    </section>
  )
}
