import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@dshfiles/plugin-ui/components/ui/toggle-group'
import { revalidateLogic, useAppForm } from '@dshfiles/plugin-ui/form'
import * as Schema from 'effect/Schema'
import { AccountConnectionMethodModel } from './account-connection-method.js'
import {
  configureAccountConnectionInputSchema,
  type AccountConnectionMethod,
  type AccountKind,
  type AccountProfile,
  type ConfigureAccountConnectionInput,
} from './api.js'

const connectionHomesFormSchema = Schema.toStandardSchemaV1(
  Schema.Struct({
    homePath: Schema.required(configureAccountConnectionInputSchema.fields.homePath),
    shadowHomePath: Schema.required(configureAccountConnectionInputSchema.fields.shadowHomePath),
  }),
)
const existingKeyFormSchema = Schema.toStandardSchemaV1(Schema.Struct({ apiKeyEnv: Schema.required(configureAccountConnectionInputSchema.fields.apiKeyEnv) }))

type ConnectionChange = Omit<ConfigureAccountConnectionInput, 'operationId'>
interface ConnectionOptionsProps {
  readonly account: AccountProfile
  readonly method: AccountConnectionMethod
  readonly busy: boolean
  readonly configure: (change: ConnectionChange) => void
}

const CLI_METHOD_LABELS = new Map<AccountKind, string>([
  ['codex', 'Existing login'],
  ['mistral', 'Mistral Vibe login'],
  ['antigravity', 'Antigravity CLI login'],
])

const methodLabel = (method: AccountConnectionMethod, account: AccountProfile): string => {
  if (method === 'subscription') return 'Claude account'
  if (method === 'device') return 'Browser sign-in'
  if (method === 'cli') return CLI_METHOD_LABELS.get(account.kind) ?? 'CLI login'
  return account.kind === 'cursor' ? 'Access token' : 'API key'
}

/** Keep common choices visible; existing credentials and custom paths remain available on demand. */
export const AccountConnectionOptions = (props: ConnectionOptionsProps): JSX.Element => {
  const methods = AccountConnectionMethodModel.allowedMethods(props.account.kind)
  const primary = methods.filter(method => method !== 'reference')
  return (
    <section aria-label="Sign-in options" className="dshx:flex dshx:min-w-0 dshx:flex-col dshx:gap-3">
      {primary.length > 1 || props.method === 'reference' ? (
        // One choice of a few: the kit ToggleGroup, its selected item the kit's, not restyled pressed buttons.
        <ToggleGroup
          aria-label="Sign-in method"
          className="dshx:w-full"
          disabled={props.busy}
          onValueChange={next => {
            const method = primary.find(candidate => candidate === next)
            if (method !== undefined && method !== props.method) props.configure({ mode: method })
          }}
          size="sm"
          type="single"
          value={props.method}
          variant="outline"
        >
          {primary.map(method => (
            <ToggleGroupItem className="dshx:min-w-0 dshx:flex-1 dshx:shrink dshx:text-xs" key={method} value={method}>
              {methodLabel(method, props.account)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      ) : null}
      <details key={`${props.account.instanceId}:${props.method}`} open={props.method === 'reference'} className="dshx:text-xs">
        <summary className="dshx:cursor-pointer dshx:text-muted-foreground">More options</summary>
        <div className="dshx:mt-3 dshx:flex dshx:flex-col dshx:gap-3">
          {methods.includes('reference') ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-pressed={props.method === 'reference'}
              disabled={props.busy}
              onClick={() => props.configure({ mode: 'reference' })}
            >
              Use existing credential
            </Button>
          ) : null}
          {props.account.kind === 'claude' && props.method === 'subscription' ? (
            <Button type="button" size="sm" variant="outline" disabled={props.busy} onClick={() => props.configure({ homePath: '~/.claude' })}>
              Use default Claude Code login
            </Button>
          ) : null}
          {props.account.kind === 'codex' || props.account.kind === 'claude' || props.account.kind === 'antigravity' || props.account.kind === 'vibe' ? (
            <ConnectionHomes key={`${props.account.instanceId}:${props.account.homePath}:${props.account.shadowHomePath}`} {...props} />
          ) : null}
        </div>
      </details>
    </section>
  )
}

/** The home-folder field of each CLI that keeps its login in a folder; any other kind is a Claude Code home. */
const HOME_FIELD = {
  codex: { label: 'Shared Codex home', description: 'Shared state. Custom homes need a separate auth overlay.' },
  antigravity: {
    label: 'HOME for agy',
    description: 'Home whose .gemini folder holds this Google login. Empty uses your own; give each extra Google account its own folder.',
  },
  vibe: { label: 'VIBE_HOME', description: 'Vibe profile folder holding the `vibe --setup` login. Empty uses ~/.vibe.' },
  claude: { label: 'CLAUDE_CONFIG_DIR', description: 'Directory containing your Claude Code login.' },
} as const satisfies Record<'codex' | 'antigravity' | 'vibe' | 'claude', { readonly label: string; readonly description: string }>

const homeFieldFor = (kind: AccountKind): (typeof HOME_FIELD)[keyof typeof HOME_FIELD] =>
  kind === 'codex' || kind === 'antigravity' || kind === 'vibe' ? HOME_FIELD[kind] : HOME_FIELD.claude

const ConnectionHomes = (props: ConnectionOptionsProps): JSX.Element => {
  const codex = props.account.kind === 'codex'
  const homeField = homeFieldFor(props.account.kind)
  const form = useAppForm({
    defaultValues: { homePath: props.account.homePath, shadowHomePath: props.account.shadowHomePath },
    validationLogic: revalidateLogic(),
    validators: { onDynamic: connectionHomesFormSchema },
    onSubmit: ({ value }) => props.configure(codex ? value : { homePath: value.homePath }),
  })
  return (
    <details className="dshx:rounded-md dshx:border dshx:p-3">
      <summary className="dshx:cursor-pointer dshx:text-xs">Existing or custom CLI home</summary>
      <form
        className="dshx:mt-3 dshx:flex dshx:flex-col dshx:gap-3"
        noValidate
        onSubmit={event => {
          event.preventDefault()
          void form.handleSubmit()
        }}
      >
        <fieldset disabled={props.busy} className="dshx:flex dshx:min-w-0 dshx:flex-col dshx:gap-3">
          <form.AppField name="homePath">{field => <field.TextField label={homeField.label} monospace description={homeField.description} />}</form.AppField>
          {codex ? (
            <form.AppField name="shadowHomePath">
              {field => (
                <field.TextField
                  label="Authentication overlay (CODEX_HOME)"
                  monospace
                  description="Existing logins are read in place. Browser sign-in replaces auth only after confirmation."
                />
              )}
            </form.AppField>
          ) : null}
          <Button type="submit" variant="outline" size="sm">
            Apply CLI home settings
          </Button>
        </fieldset>
      </form>
    </details>
  )
}

const keyEnvExample = (kind: AccountProfile['kind']): string => {
  switch (kind) {
    case 'commandcode':
      return 'COMMANDCODE_API_KEY'
    case 'opencode-go':
      return 'OPENCODE_API_KEY'
    case 'mistral':
      return 'MISTRAL_API_KEY'
    default:
      return 'CLAUDE_WORK_API_KEY'
  }
}

export const ExistingConnectionReference = (props: ConnectionOptionsProps): JSX.Element => {
  const form = useAppForm({
    defaultValues: { apiKeyEnv: props.account.apiKeyEnv },
    validationLogic: revalidateLogic(),
    validators: { onDynamic: existingKeyFormSchema },
    onSubmit: ({ value }) => props.configure(value),
  })
  const example = keyEnvExample(props.account.kind)
  return (
    <form
      className="dshx:flex dshx:min-w-0 dshx:flex-col dshx:gap-3"
      noValidate
      onSubmit={event => {
        event.preventDefault()
        void form.handleSubmit()
      }}
    >
      <fieldset disabled={props.busy} className="dshx:flex dshx:min-w-0 dshx:flex-col dshx:gap-3">
        <form.AppField name="apiKeyEnv">
          {field => (
            <field.TextField
              label="Existing credential reference"
              monospace
              placeholder={example}
              description="An existing DSH credential or an environment variable DSH was started with."
            />
          )}
        </form.AppField>
        <Button type="submit" variant="outline" size="sm">
          Apply credential reference
        </Button>
      </fieldset>
    </form>
  )
}
