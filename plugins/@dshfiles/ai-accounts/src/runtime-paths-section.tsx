import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { Input } from '@dshfiles/plugin-ui/components/ui/input'
import { CopyIcon } from '@dshfiles/plugin-ui/icons'
import { useState } from 'react'
import type { WorkspacePickerPorts } from '@dshfiles/workspace-folder-picker/picker'
import { ApiKeySetupDialog } from './api-key-setup-dialog.js'
import { AccountsRules, vibeBridge, type AccountDraft } from './api.js'
import { NumberedSection } from './panel-primitives.js'
import { AccountDraftModel } from './account-draft.js'
import { shouldOfferCredentialSetup } from './credential-setup-model.js'
import type { AccountsPanelState } from './use-accounts-panel-state.js'
import { ShellCommand } from './shell-command.js'
import { VibeBridgeSwitch } from './vibe-bridge-switch.js'

const PathField = (props: {
  readonly label: string
  readonly hint: string
  readonly ariaLabel: string
  readonly value: string
  readonly placeholder: string
  readonly onChange: (value: string) => void
  readonly onBlur?: () => void
}): JSX.Element => (
  <div className="dshx:grid dshx:min-w-0 dshx:grid-cols-[minmax(140px,0.48fr)_minmax(0,1fr)] dshx:items-center dshx:gap-3 dshx:rounded-lg dshx:border dshx:bg-muted/30 dshx:p-3 dshx:@max-pane-narrow:grid-cols-1">
    <span className="dshx:flex dshx:flex-col dshx:gap-1">
      <span className="dshx:text-sm dshx:font-medium">{props.label}</span>
      <small className="dshx:text-xs dshx:text-muted-foreground">{props.hint}</small>
    </span>
    <Input
      aria-label={props.ariaLabel}
      className="dshx:font-mono! dshx:text-xs"
      onBlur={props.onBlur}
      onChange={event => props.onChange(event.target.value)}
      placeholder={props.placeholder}
      spellCheck={false}
      value={props.value}
    />
  </div>
)

const KEY_FIELD = {
  codex: null,
  'github-copilot': null,
  claude: {
    label: 'Setup token',
    hint: 'Optional `claude setup-token` reference. The value stays in DSH credentials or DSH’s environment.',
    placeholder: 'CLAUDE_WORK_API_KEY',
  },
  'opencode-go': {
    label: 'API KEY',
    hint: 'Name the key reference. The value stays in DSH credentials or DSH’s environment.',
    placeholder: 'OPENCODE_API_KEY',
  },
  commandcode: { label: 'API KEY', hint: 'Name the key reference. Empty falls back to `cmd login`.', placeholder: 'COMMANDCODE_API_KEY' },
  cursor: { label: 'ACCESS TOKEN', hint: 'Optional token reference. Empty uses the `cursor-agent login`.', placeholder: 'CURSOR_WORK_API_KEY' },
  mistral: {
    label: 'API KEY',
    hint: 'Optional API key reference. Empty on Mistral Vibe login runs the Vibe CLI (Vibe & Studio allowance); a named key uses the Mistral HTTP API (API credit / pay-as-you-go).',
    placeholder: 'MISTRAL_WORK_API_KEY',
  },
  antigravity: null,
  // A Vibe account's only path is its VIBE_HOME, which gets its own field below; it carries no key reference.
  vibe: null,
} satisfies Record<AccountDraft['kind'], { readonly label: string; readonly hint: string; readonly placeholder: string } | null>

const launchCommandFor = (draft: AccountDraft): string | null => {
  if (draft.kind === 'codex' && draft.shadowHomePath.trim() !== '') return ShellCommand.withEnvironment('CODEX_HOME', draft.shadowHomePath, 'codex')
  if (draft.kind === 'claude') return claudeLaunchCommand(draft.homePath.trim())
  if (draft.kind === 'antigravity') return antigravityLaunchCommand(draft.homePath.trim())
  if (draft.kind === 'vibe' || (draft.kind === 'mistral' && AccountsRules.mistralUsesCliTransport(draft))) return vibeLaunchCommand(draft.homePath.trim())
  return null
}

/**
 * Claude Code reads its default login only with CLAUDE_CONFIG_DIR unset; a quoted `~` would not expand. A `~/` path
 * names no platform, so it keeps the POSIX form; a Windows Host shows its homes drive-absolute, which get PowerShell.
 */
const claudeLaunchCommand = (homePath: string): string | null => {
  if (homePath === '') return null
  if (/^~\/\.claude\/?$/u.test(homePath)) return 'claude'
  if (homePath.startsWith('~/')) return `CLAUDE_CONFIG_DIR="$HOME"/${ShellCommand.posixQuote(homePath.slice(2))} claude`
  return ShellCommand.withEnvironment('CLAUDE_CONFIG_DIR', homePath, 'claude')
}

/** `agy` finds its login under `$HOME/.gemini`; an empty home is the user's own, and a quoted `~` would not expand. */
const antigravityLaunchCommand = (homePath: string): string => {
  if (homePath === '' || /^~\/?$/u.test(homePath)) return 'agy'
  if (homePath.startsWith('~/')) return `HOME="$HOME"/${ShellCommand.posixQuote(homePath.slice(2))} agy`
  return ShellCommand.withEnvironment('HOME', homePath, 'agy')
}

/** `vibe` reads its login from VIBE_HOME; an empty home is the user's own default profile. */
const vibeLaunchCommand = (homePath: string): string => {
  if (homePath === '' || /^~\/\.vibe\/?$/u.test(homePath)) return 'vibe --setup'
  if (homePath.startsWith('~/')) return `VIBE_HOME="$HOME"/${ShellCommand.posixQuote(homePath.slice(2))} vibe --setup`
  return ShellCommand.withEnvironment('VIBE_HOME', homePath, 'vibe --setup')
}

export const RuntimePathsSection = (props: {
  readonly state: AccountsPanelState
  readonly draft: AccountDraft
  readonly folderPicker: WorkspacePickerPorts
}): JSX.Element => {
  const draft = props.draft
  const { setDraft, copy, save } = props.state
  const [configureOpen, setConfigureOpen] = useState(false)
  const launchCommand = launchCommandFor(draft)
  const keyField = KEY_FIELD[draft.kind]
  const credentialRef = draft.apiKeyEnv.trim()
  const credentialInfo = props.state.credentialInfo
  const canConfigureKey = shouldOfferCredentialSetup({
    setupAvailable: props.state.credentialSetupAvailable,
    draftInstanceId: draft.instanceId,
    selectedInstanceId: props.state.selected?.instanceId,
    accountKind: draft.kind,
  })
  const configureLabel = credentialInfo?.configured === true ? 'Replace or import key…' : 'Set up key…'
  let credentialStatus = 'Credential status is not available yet.'
  if (!AccountsRules.isKeyEnvName(credentialRef))
    credentialStatus =
      'Choose a name ending in _API_KEY, then use Set up key to add a value or import it from Secret Catalog. The secret value never goes in account JSON.'
  else if (props.state.credentialInfoLoading) credentialStatus = 'Checking credential status…'
  else if (credentialInfo?.configured === true)
    credentialStatus =
      credentialInfo.source === 'env'
        ? 'Using DSH’s environment, which wins over saved credentials. To change this key, update that variable and restart DSH.'
        : `Key is available from ${credentialInfo.source ?? 'a DSH credential source'}. You can replace or import it below; changes apply to the next request.`
  else if (credentialInfo?.configured === false && !credentialInfo.writable)
    credentialStatus = 'This key comes from a read-only source. Change the source itself. Saved-key setup is unavailable for this reference.'
  else if (credentialInfo?.configured === false) credentialStatus = 'No key is saved yet. Use Set up key to enter one or import it from Secret Catalog.'
  else if (props.state.credentialInfoUnavailable)
    credentialStatus =
      'Credential status is unavailable. Check that DSH credential management is enabled. Setup actions stay disabled until the source can be verified.'
  return (
    <NumberedSection
      actions={
        launchCommand === null ? null : (
          <Button
            onClick={() => void copy(launchCommand, 'Launch command copied. Run it in a terminal to open this account interactively.')}
            size="xs"
            type="button"
            variant="outline"
          >
            <CopyIcon />
            Copy launch command
          </Button>
        )
      }
      description="Absolute path on this host"
      heading="Runtime paths"
    >
      {draft.kind === 'codex' ? (
        <>
          <PathField
            ariaLabel="CODEX_HOME"
            hint="Shared threads, skills and plugins."
            label="CODEX_HOME"
            onChange={homePath => setDraft({ ...draft, homePath })}
            placeholder="~/.codex"
            value={draft.homePath}
          />
          <PathField
            ariaLabel="Shadow home path"
            hint="Per-account home keeping auth.json separate while sharing state."
            label="Shadow home"
            onChange={shadowHomePath => setDraft({ ...draft, shadowHomePath })}
            placeholder="Leave empty for one under the shadow root"
            value={draft.shadowHomePath}
          />
        </>
      ) : null}
      {draft.kind === 'claude' ? (
        <PathField
          ariaLabel="CLAUDE_CONFIG_DIR"
          hint="Where Claude Code keeps this account's login. One directory per account."
          label="CLAUDE_CONFIG_DIR"
          onChange={homePath => setDraft({ ...draft, homePath })}
          placeholder="~/.claude"
          value={draft.homePath}
        />
      ) : null}
      {draft.kind === 'antigravity' ? (
        <PathField
          ariaLabel="HOME for agy"
          hint="Where the Antigravity CLI keeps this account's Google login (~/.gemini). Empty uses your own home; give each extra Google account its own folder."
          label="HOME for agy"
          onChange={homePath => setDraft({ ...draft, homePath })}
          placeholder="empty: ~ (agy acp --login)"
          value={draft.homePath}
        />
      ) : null}
      {draft.kind === 'vibe' || (draft.kind === 'mistral' && AccountsRules.mistralUsesCliTransport(draft)) ? (
        <>
          <PathField
            ariaLabel="VIBE_HOME"
            hint="The folder `vibe --setup` signed in to. Empty uses your own ~/.vibe; a thread on this account draws that plan's Vibe & Studio allowance."
            label="VIBE_HOME"
            onChange={homePath => setDraft({ ...draft, homePath })}
            placeholder="~/.vibe"
            value={draft.homePath}
          />
          <VibeBridgeSwitch
            bridge={draft.kind === 'mistral' ? AccountsRules.mistralBridge(draft.bridge) : vibeBridge(draft.bridge)}
            disabled={props.state.saving === true}
            onChange={bridge => {
              const next = { ...draft, bridge }
              setDraft(next)
              void save(next)
            }}
          />
        </>
      ) : null}
      {keyField === null ? null : (
        <>
          <PathField
            ariaLabel={`${keyField.label} reference name`}
            hint={`${keyField.hint} This is a credential name, not the key value.`}
            label={keyField.label}
            onChange={apiKeyEnv => setDraft({ ...draft, apiKeyEnv })}
            onBlur={() => {
              if (props.state.dirty && props.state.problem === null) void save(draft)
            }}
            placeholder={AccountDraftModel.suggestedApiKeyRef(draft.instanceId)}
            value={draft.apiKeyEnv}
          />
          {!AccountsRules.isKeyEnvName(credentialRef) ? (
            <Button
              className="dshx:self-start"
              onClick={() => setDraft({ ...draft, apiKeyEnv: AccountDraftModel.suggestedApiKeyRef(draft.instanceId) })}
              size="sm"
              type="button"
              variant="outline"
            >
              Use suggested key name
            </Button>
          ) : null}
          <div className="dshx:flex dshx:flex-wrap dshx:items-center dshx:justify-between dshx:gap-3 dshx:px-1">
            <p className="dshx:text-xs dshx:text-muted-foreground">{credentialStatus}</p>
            {canConfigureKey ? (
              <Button
                onClick={() => {
                  const setupDraft = AccountsRules.isKeyEnvName(credentialRef)
                    ? draft
                    : { ...draft, apiKeyEnv: AccountDraftModel.suggestedApiKeyRef(draft.instanceId) }
                  setDraft(setupDraft)
                  if (!AccountsRules.isKeyEnvName(credentialRef) || props.state.dirty) {
                    void save(setupDraft).then(saved => saved && setConfigureOpen(true))
                    return
                  }
                  setConfigureOpen(true)
                }}
                size="sm"
                type="button"
                variant="outline"
              >
                {configureLabel}
              </Button>
            ) : null}
          </div>
          <ApiKeySetupDialog draft={draft} folderPicker={props.folderPicker} onOpenChange={setConfigureOpen} open={configureOpen} state={props.state} />
        </>
      )}
      {draft.kind === 'commandcode' ? (
        <PathField
          ariaLabel="API base URL"
          hint="Leave empty for Command Code's own deployment."
          label="API base URL"
          onChange={apiBaseUrl => setDraft({ ...draft, apiBaseUrl })}
          placeholder="https://api.commandcode.ai"
          value={draft.apiBaseUrl}
        />
      ) : null}
    </NumberedSection>
  )
}
