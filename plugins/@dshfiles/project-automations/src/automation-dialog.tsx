import { Combobox } from '@dshfiles/plugin-ui/components/ui/combobox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@dshfiles/plugin-ui/components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '@dshfiles/plugin-ui/components/ui/field'
import { ToggleGroup, ToggleGroupItem } from '@dshfiles/plugin-ui/components/ui/toggle-group'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { Input } from '@dshfiles/plugin-ui/components/ui/input'
import { revalidateLogic, useAppForm } from '@dshfiles/plugin-ui/form'
import { useQuery } from '@dshfiles/plugin-ui/query'
import { useId } from 'react'
import { automationFormProblem, AutomationFormModel, type AutomationForm, type CheckoutDestination } from './automation-form.js'

export interface ProjectChoice {
  readonly projectId: string
  readonly title: string
  readonly path: string
}

const WEEKDAYS = [
  ['1', 'Mon'],
  ['2', 'Tue'],
  ['3', 'Wed'],
  ['4', 'Thu'],
  ['5', 'Fri'],
  ['6', 'Sat'],
  ['7', 'Sun'],
] as const

/** Every zone the browser knows, with the saved one first kept even when the list lacks it (an older alias). */
const timeZoneOptions = (current: string): readonly { readonly value: string; readonly label: string }[] => {
  const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []
  const all = zones.includes(current) || current === '' ? zones : [current, ...zones]
  return (all.includes('UTC') ? all : [...all, 'UTC']).map(zone => ({ value: zone, label: zone.replaceAll('_', ' ') }))
}

type LoadDestination = (projectId: string) => Promise<CheckoutDestination | null>

/**
 * Where each run's new thread edits files, as the New thread row offers it: the project checkout, or a new workspace
 * of its own from the main branch or any local or fetched remote bookmark. Hidden outside a jj or git repository.
 */
const WorkspacePicker = (props: {
  readonly projectId: string
  readonly loadDestination: LoadDestination
  readonly value: string
  readonly onValueChange: (value: string) => void
}): JSX.Element | null => {
  const labelId = useId()
  const query = useQuery({
    queryKey: ['dshfiles-project-automations', 'destination', props.projectId],
    enabled: props.projectId !== '',
    queryFn: () => props.loadDestination(props.projectId),
    staleTime: 30_000,
    retry: false,
  })
  const destination = query.data ?? null
  if (props.projectId === '' || (destination === null && !query.isPending)) return null
  const options = destination === null ? [] : AutomationFormModel.checkoutOptions(destination, props.value)
  const selected = options.find(option => option.value === props.value)
  const base = props.value.startsWith('own:') ? props.value.slice('own:'.length) : undefined
  return (
    <Field>
      <FieldLabel id={labelId}>Workspace</FieldLabel>
      <Combobox
        label="Thread workspace"
        matchTriggerWidth
        disabled={destination === null}
        value={props.value}
        placeholder={destination === null ? 'Reading the repository…' : 'Choose a workspace'}
        emptyLabel="No bookmark matches."
        searchAbove={0}
        searchPlaceholder="Search bookmarks, remote ones included…"
        options={options.map(option => ({
          value: option.value,
          label: option.label,
          description: option.description,
          group: option.group,
          keywords: option.remote ? ['remote', option.group] : [option.group],
        }))}
        onValueChange={props.onValueChange}
      />
      {selected === undefined ? null : (
        <FieldDescription>
          {props.value === 'in-place'
            ? 'Each run’s thread edits the project checkout itself.'
            : base === undefined
              ? `Each run’s thread gets a new workspace of its own from ${destination?.mainBookmark ?? 'the project’s main branch'}.`
              : `Each run’s thread gets a new workspace of its own from ${base}${selected.remote ? ', fetched first' : ''}.`}
        </FieldDescription>
      )}
    </Field>
  )
}

/**
 * Create or edit one automation. The Host validates the schedule (time zone, cron, DST) and the template again and
 * answers with what to fix; that message is shown under the form.
 */
export const AutomationDialog = (props: {
  readonly open: boolean
  readonly editing: boolean
  readonly initial: AutomationForm
  readonly projects: readonly ProjectChoice[]
  readonly threads: readonly { readonly sessionId: string; readonly title: string }[]
  /** The project's repository for the workspace picker; null outside one. Without it the picker is not shown. */
  readonly loadDestination?: LoadDestination | undefined
  readonly pending: boolean
  readonly error: string | null
  readonly onOpenChange: (open: boolean) => void
  readonly onSubmit: (form: AutomationForm) => void
}): JSX.Element => {
  const projectLabel = useId()
  const weekdaysLabel = useId()
  const timeId = useId()
  const loadDestination = props.loadDestination
  const form = useAppForm({
    defaultValues: props.initial,
    validationLogic: revalidateLogic(),
    validators: { onDynamic: ({ value }) => automationFormProblem(value) },
    onSubmit: ({ value }) => props.onSubmit(value),
  })
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="dshx-root dshx:max-h-[90dvh] dshx:overflow-y-auto dshx:sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{props.editing ? 'Edit automation' : 'New automation'}</DialogTitle>
          <DialogDescription>Each run sends this prompt to a thread in the project.</DialogDescription>
        </DialogHeader>
        <form
          aria-label="Automation"
          className="dshx:flex dshx:min-w-0 dshx:flex-col dshx:gap-4"
          onSubmit={event => {
            event.preventDefault()
            void form.handleSubmit()
          }}
        >
          <form.AppField name="title">{field => <field.TextField label="Name" required />}</form.AppField>
          <form.Field name="projectId">
            {field => (
              <Field>
                <FieldLabel id={projectLabel}>Project</FieldLabel>
                <Combobox
                  label="Project"
                  matchTriggerWidth
                  value={field.state.value}
                  placeholder="Choose a project"
                  emptyLabel="No registered project. Open a folder in DSH first."
                  options={props.projects.map(project => ({
                    value: project.projectId,
                    label: project.title,
                    description: project.path,
                    keywords: [project.path],
                  }))}
                  onValueChange={value => {
                    field.handleChange(value)
                    // Another project has other bookmarks: run in its checkout until a workspace is chosen again.
                    form.setFieldValue('checkout', 'in-place')
                  }}
                />
              </Field>
            )}
          </form.Field>
          <form.Subscribe selector={state => [state.values.destinationKind, state.values.projectId] as const}>
            {([destinationKind, projectId]) => (
              <>
                <form.AppField name="destinationKind">
                  {field => (
                    <field.SelectField
                      label="Post into"
                      options={[
                        { value: 'new-thread', label: 'A new thread each run' },
                        { value: 'existing-thread', label: 'One existing thread' },
                      ]}
                    />
                  )}
                </form.AppField>
                {destinationKind === 'existing-thread' ? (
                  <form.Field name="sessionId">
                    {field => (
                      <Field>
                        <FieldLabel id={`${field.name}-label`}>Thread</FieldLabel>
                        <Combobox
                          label="Thread"
                          matchTriggerWidth
                          value={field.state.value}
                          placeholder="Choose a thread"
                          emptyLabel="No thread is open in this project. Start one first, or post into a new thread each run."
                          options={props.threads.map(thread => ({ value: thread.sessionId, label: thread.title }))}
                          onValueChange={value => field.handleChange(value)}
                        />
                        <FieldDescription>Each run sends its prompt into this thread, like a message you send yourself.</FieldDescription>
                      </Field>
                    )}
                  </form.Field>
                ) : loadDestination === undefined ? null : (
                  <form.Field name="checkout">
                    {field => (
                      <WorkspacePicker
                        projectId={projectId}
                        loadDestination={loadDestination}
                        value={field.state.value}
                        onValueChange={value => field.handleChange(value)}
                      />
                    )}
                  </form.Field>
                )}
              </>
            )}
          </form.Subscribe>
          <form.AppField name="triggerKind">
            {field => (
              <field.SelectField
                label="Trigger"
                options={[
                  { value: 'schedule', label: 'Schedule' },
                  { value: 'webhook', label: 'Webhook' },
                ]}
              />
            )}
          </form.AppField>
          <form.Subscribe selector={state => [state.values.triggerKind, state.values.timingKind] as const}>
            {([triggerKind, timingKind]) =>
              triggerKind === 'webhook' ? (
                <>
                  <form.Field name="secretRef">
                    {field => (
                      <Field>
                        <FieldLabel htmlFor={`${field.name}-input`}>Signing secret</FieldLabel>
                        <input
                          id={`${field.name}-input`}
                          data-secret-input="reference"
                          className="dshx:h-9 dshx:w-full dshx:rounded-md dshx:border dshx:border-input dshx:bg-transparent dshx:px-3 dshx:font-mono! dshx:text-sm"
                          placeholder="secret:WEBHOOK_SECRET"
                          value={field.state.value}
                          onBlur={field.handleBlur}
                          onChange={event => field.handleChange(event.currentTarget.value)}
                        />
                        <FieldDescription>
                          A global Secret Catalog alias. DSH stores only this reference and reads the value on this host for each request.
                        </FieldDescription>
                      </Field>
                    )}
                  </form.Field>
                  <form.AppField name="ratePerMinute">{field => <field.TextField label="Requests per minute" />}</form.AppField>
                </>
              ) : (
                <>
                  <form.AppField name="timingKind">
                    {field => (
                      <field.SelectField
                        label="Repeat"
                        options={[
                          { value: 'daily', label: 'Every day' },
                          { value: 'weekly', label: 'On weekdays' },
                          { value: 'cron', label: 'Cron expression' },
                          { value: 'every', label: 'Every few minutes' },
                        ]}
                      />
                    )}
                  </form.AppField>
                  {timingKind === 'cron' ? (
                    <form.AppField name="cron">{field => <field.TextField label="Cron expression" monospace placeholder="0 9 * * 1-5" />}</form.AppField>
                  ) : null}
                  {timingKind === 'daily' || timingKind === 'weekly' ? (
                    <form.Field name="time">
                      {field => (
                        <Field>
                          <FieldLabel htmlFor={timeId}>Time</FieldLabel>
                          <Input
                            id={timeId}
                            type="time"
                            className="dshx:w-fit"
                            value={field.state.value}
                            onBlur={field.handleBlur}
                            onChange={event => field.handleChange(event.currentTarget.value)}
                          />
                        </Field>
                      )}
                    </form.Field>
                  ) : null}
                  {timingKind === 'weekly' ? (
                    <form.Field name="weekdays">
                      {field => (
                        <Field>
                          <FieldLabel id={weekdaysLabel}>Weekdays</FieldLabel>
                          <ToggleGroup
                            aria-labelledby={weekdaysLabel}
                            type="multiple"
                            variant="outline"
                            size="sm"
                            value={[...field.state.value]}
                            onValueChange={value => field.handleChange(value)}
                          >
                            {WEEKDAYS.map(([value, label]) => (
                              <ToggleGroupItem key={value} value={value} aria-label={label}>
                                {label}
                              </ToggleGroupItem>
                            ))}
                          </ToggleGroup>
                        </Field>
                      )}
                    </form.Field>
                  ) : null}
                  {timingKind === 'every' ? (
                    <form.AppField name="everyMinutes">{field => <field.TextField label="Every (minutes)" placeholder="60" />}</form.AppField>
                  ) : (
                    <form.Field name="timeZone">
                      {field => (
                        <Field>
                          <FieldLabel id={`${field.name}-label`}>Time zone</FieldLabel>
                          <Combobox
                            label="Time zone"
                            matchTriggerWidth
                            value={field.state.value}
                            placeholder="Choose a time zone"
                            searchPlaceholder="Search by city or region"
                            emptyLabel="No time zone matches."
                            options={timeZoneOptions(field.state.value)}
                            onValueChange={value => field.handleChange(value)}
                          />
                        </Field>
                      )}
                    </form.Field>
                  )}
                </>
              )
            }
          </form.Subscribe>
          <form.Subscribe selector={state => state.values.triggerKind}>
            {triggerKind => (
              <form.AppField name="prompt">
                {field => (
                  <field.TextAreaField
                    label="Prompt"
                    required
                    rows={5}
                    placeholder="Review open pull requests and summarize what needs attention."
                    // The template syntax reads a webhook request: it has nothing to read on a schedule.
                    {...(triggerKind === 'webhook' && {
                      description: 'Read the request with {{body.path.to.field}} and {{headers.name}}; inserted values are marked as untrusted data.',
                    })}
                  />
                )}
              </form.AppField>
            )}
          </form.Subscribe>
          <div className="dshx:grid dshx:grid-cols-3 dshx:gap-3 dshx:max-sm:grid-cols-1">
            <form.AppField name="agentPreset">{field => <field.TextField label="Agent preset (optional)" />}</form.AppField>
            <form.AppField name="provider">{field => <field.TextField label="Provider (optional)" />}</form.AppField>
            <form.AppField name="model">{field => <field.TextField label="Model (optional)" />}</form.AppField>
          </div>
          <form.AppField name="enabled">
            {field => <field.SwitchField label="Enabled" description="A paused automation never starts a thread." />}
          </form.AppField>
          <form.Subscribe selector={state => state.errors}>
            {errors => {
              const messages = [...new Set([...errors.filter(error => typeof error === 'string'), ...(props.error === null ? [] : [props.error])])]
              return messages.length === 0 ? null : (
                <p role="alert" className="dshx:m-0 dshx:text-sm dshx:text-destructive">
                  {messages.join(' ')}
                </p>
              )
            }}
          </form.Subscribe>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>
              Cancel
            </Button>
            <form.AppForm>
              <form.SubmitButton disabled={props.pending}>{props.editing ? 'Save automation' : 'Create automation'}</form.SubmitButton>
            </form.AppForm>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
