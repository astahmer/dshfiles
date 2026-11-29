import { Alert, AlertDescription } from '@dshfiles/plugin-ui/components/ui/alert'
import { Input } from '@dshfiles/plugin-ui/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from '@dshfiles/plugin-ui/components/ui/input-group'
import { Switch } from '@dshfiles/plugin-ui/components/ui/switch'
import { useEffect, useId, useState, type ReactNode } from 'react'
import type { ManagerPreferences } from './api.js'
import type { McpServersTranslate } from './locales.js'
import { useSavePreferences } from './server-queries.js'

const TIMEOUT_MIN = 5
const TIMEOUT_MAX = 600

/** A typed timeout as whole seconds within bounds, or undefined when it cannot be saved. */
const timeoutSeconds = (text: string): number | undefined => {
  const trimmed = text.trim()
  if (!/^\d+$/u.test(trimmed)) return undefined
  const seconds = Number(trimmed)
  return seconds >= TIMEOUT_MIN && seconds <= TIMEOUT_MAX ? seconds : undefined
}

/** A typed OAuth client name, or undefined when it is blank (the Host requires one). */
const clientName = (text: string): string | undefined => {
  const trimmed = text.trim()
  return trimmed === '' ? undefined : trimmed
}

export class PreferencesFormModel {
  static readonly timeoutSeconds = timeoutSeconds
  static readonly clientName = clientName
}

/** A text draft that follows the saved value until edited, and commits on Enter or when the field is left. */
const useDraft = (saved: string) => {
  const [draft, setDraft] = useState(saved)
  const [editing, setEditing] = useState(false)
  useEffect(() => {
    if (!editing) setDraft(saved)
  }, [saved, editing])
  const edit = (next: string): void => {
    setEditing(true)
    setDraft(next)
  }
  return { draft, setDraft: edit, done: () => setEditing(false) }
}

/** One preference in the Settings row grammar: its name and line on the left, the control on the right; stacked on a phone. */
const Row = (props: {
  readonly id: string
  readonly label: string
  readonly hint: string
  readonly error?: string | undefined
  readonly children: ReactNode
}) => (
  <div className="dshx:flex dshx:min-w-0 dshx:items-start dshx:justify-between dshx:gap-6 dshx:py-3.5 dshx:settings-row dshx:@max-pane-narrow:flex-col dshx:@max-pane-narrow:gap-2">
    <div className="dshx:flex dshx:min-w-0 dshx:flex-1 dshx:flex-col dshx:gap-1">
      <label className="dshx:settings-label" htmlFor={props.id}>
        {props.label}
      </label>
      <p className="dshx:m-0 dshx:settings-description" id={`${props.id}-hint`}>
        {props.hint}
      </p>
      {props.error === undefined ? null : (
        <p className="dshx:m-0 dshx:text-xs dshx:text-destructive" role="alert">
          {props.error}
        </p>
      )}
    </div>
    {props.children}
  </div>
)

/**
 * The manager's preferences save as they change, as every Settings row does (round ten): the switches at once, the
 * timeout and the client name on Enter or when the field is left, and only when the value can be saved. Each field
 * is as wide as what it holds: a three-digit timeout, a short name.
 */
export const PreferencesForm = (props: { readonly t: McpServersTranslate; readonly preferences: ManagerPreferences }): JSX.Element => {
  const { t, preferences } = props
  const id = useId()
  const save = useSavePreferences()
  const timeout = useDraft(String(preferences.toolCallTimeoutSeconds))
  const name = useDraft(preferences.oauthClientName)
  const [timeoutInvalid, setTimeoutInvalid] = useState(false)
  const [nameInvalid, setNameInvalid] = useState(false)
  const write = (patch: Partial<ManagerPreferences>): void => {
    save.mutate({ ...preferences, ...patch })
  }
  const commitTimeout = (): void => {
    timeout.done()
    const seconds = timeoutSeconds(timeout.draft)
    setTimeoutInvalid(seconds === undefined)
    if (seconds !== undefined && seconds !== preferences.toolCallTimeoutSeconds) write({ toolCallTimeoutSeconds: seconds })
  }
  const commitName = (): void => {
    name.done()
    const next = clientName(name.draft)
    setNameInvalid(next === undefined)
    if (next !== undefined && next !== preferences.oauthClientName) write({ oauthClientName: next })
  }
  return (
    <section aria-labelledby={`${id}-heading`} className="dshx:flex dshx:flex-col" data-mcp-preferences="">
      <h2 className="dshx:m-0 dshx:settings-heading" id={`${id}-heading`}>
        {t('preferences')}
      </h2>
      <Row hint={t('connectOnStartupHint')} id={`${id}-startup`} label={t('connectOnStartup')}>
        <Switch
          aria-describedby={`${id}-startup-hint`}
          checked={preferences.connectOnStartup}
          id={`${id}-startup`}
          onCheckedChange={connectOnStartup => write({ connectOnStartup })}
        />
      </Row>
      <Row hint={t('registrySearchHint')} id={`${id}-registry`} label={t('registrySearch')}>
        <Switch
          aria-describedby={`${id}-registry-hint`}
          checked={preferences.registrySearch}
          id={`${id}-registry`}
          onCheckedChange={registrySearch => write({ registrySearch })}
        />
      </Row>
      <Row error={timeoutInvalid ? t('toolCallTimeoutInvalid') : undefined} hint={t('toolCallTimeoutHint')} id={`${id}-timeout`} label={t('toolCallTimeout')}>
        <InputGroup className="dshx:w-28 dshx:shrink-0">
          <InputGroupInput
            aria-describedby={`${id}-timeout-hint`}
            aria-invalid={timeoutInvalid}
            className="dshx:text-right dshx:font-mono! dshx:tabular-nums"
            data-mcp-timeout=""
            id={`${id}-timeout`}
            inputMode="numeric"
            onBlur={commitTimeout}
            onChange={event => {
              timeout.setDraft(event.currentTarget.value)
              setTimeoutInvalid(false)
            }}
            onKeyDown={event => {
              if (event.key === 'Enter') commitTimeout()
            }}
            value={timeout.draft}
          />
          <InputGroupAddon align="inline-end">
            <InputGroupText>s</InputGroupText>
          </InputGroupAddon>
        </InputGroup>
      </Row>
      <Row error={nameInvalid ? t('oauthClientNameInvalid') : undefined} hint={t('oauthClientNameHint')} id={`${id}-oauth`} label={t('oauthClientName')}>
        <Input
          aria-describedby={`${id}-oauth-hint`}
          aria-invalid={nameInvalid}
          className="dshx:w-64 dshx:max-w-full"
          data-mcp-oauth-name=""
          id={`${id}-oauth`}
          onBlur={commitName}
          onChange={event => {
            name.setDraft(event.currentTarget.value)
            setNameInvalid(false)
          }}
          onKeyDown={event => {
            if (event.key === 'Enter') commitName()
          }}
          value={name.draft}
        />
      </Row>
      {save.isError ? (
        <Alert variant="destructive">
          <AlertDescription>{t('error')}</AlertDescription>
        </Alert>
      ) : null}
      {save.isSuccess ? (
        <span className="dshx:pt-2 dshx:text-xs dshx:text-muted-foreground" role="status">
          {t('preferencesSaved')}
        </span>
      ) : null}
    </section>
  )
}
