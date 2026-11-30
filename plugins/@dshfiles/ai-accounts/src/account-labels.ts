import type { AccountProfile, AccountsFile } from './api.js'

export const KIND_LABEL = {
  codex: 'Codex',
  claude: 'Claude',
  'opencode-go': 'OpenCode Go',
  commandcode: 'Command Code',
  'github-copilot': 'GitHub Copilot',
  cursor: 'Cursor',
  mistral: 'Mistral',
  antigravity: 'Antigravity',
  vibe: 'Vibe CLI',
} satisfies Record<AccountProfile['kind'], string>

/** Vibe is Mistral's own CLI, so it keeps the Mistral brand orange (white glyphs stay legible on it). */
const MISTRAL_ACCENT = '#FA520F'

export const KIND_ACCENT = {
  codex: '#10A37F',
  claude: '#D97757',
  'opencode-go': '#3B82F6',
  commandcode: '#0E7490',
  'github-copilot': '#24292F',
  cursor: '#6B7280',
  mistral: MISTRAL_ACCENT,
  antigravity: '#4285F4',
  vibe: MISTRAL_ACCENT,
} satisfies Record<AccountProfile['kind'], string>

/** Rail group headings, in the order the groups are listed. */
export const KIND_GROUPS: readonly AccountProfile['kind'][] = [
  'codex',
  'claude',
  'antigravity',
  'github-copilot',
  'mistral',
  'vibe',
  'opencode-go',
  'commandcode',
  'cursor',
]

/** Kinds that publish a model route; the rest only track identity and quota. */
const routedKind = (kind: AccountProfile['kind']): boolean => kind !== 'cursor'

export const STATE_LABEL = {
  healthy: 'Authenticated',
  cooling: 'Rate limited',
  exhausted: 'Plan limits spent',
  disabled: 'Off',
  unconfigured: 'Not signed in',
} satisfies Record<AccountProfile['state'], string>

export const DISTRIBUTIONS: readonly AccountsFile['distribution'][] = ['sticky', 'priority', 'round-robin', 'balanced']

export const DISTRIBUTION_LABEL = {
  sticky: 'Sticky',
  priority: 'Priority',
  'round-robin': 'Round-robin',
  balanced: 'Balanced',
} satisfies Record<AccountsFile['distribution'], string>

export const DISTRIBUTION_HINT = {
  sticky: 'Keep each conversation on its selected account to reuse its prompt cache. Switch only if that account is unavailable.',
  priority: 'Use compatible accounts for the selected provider and model in account-list order. Stay on the first available until it is rate-limited.',
  'round-robin': 'Move to the next available account with the same provider and model on every request.',
  balanced: 'Choose among compatible accounts, favoring accounts used least recently.',
} satisfies Record<AccountsFile['distribution'], string>

/** What connects a new account, for the notice the rail shows after creating one. */
const connectHintFor = (kind: AccountProfile['kind']): string => {
  if (kind === 'codex') return 'Sign in with the copied command (Session section) and the identity fills itself in.'
  if (kind === 'claude') return 'Sign in with the copied command (Session section); quota and identity fill themselves in.'
  if (kind === 'cursor') return 'Run cursor-agent login; this account tracks quota while sessions use the Cursor Agent runtime.'
  if (kind === 'commandcode') return 'Run `cmd login` or set COMMANDCODE_API_KEY and the picker publishes the route.'
  if (kind === 'github-copilot') return 'Sign in with GitHub to connect your Copilot subscription.'
  if (kind === 'antigravity')
    return 'Run `agy acp --login` with your Google account; the picker lists the models its plan offers (Gemini 4 needs Google AI Pro or Ultra).'
  if (kind === 'mistral')
    return 'Run `vibe --setup` (Launch browser) to use your Vibe & Studio allowance through the Vibe CLI, or store MISTRAL_API_KEY for the Mistral HTTP API.'
  if (kind === 'vibe')
    return 'Run `vibe --setup` (Launch browser) on the Host; this route drives that signed-in CLI, so its steps draw the Vibe & Studio allowance.'
  return 'Set OPENCODE_API_KEY (or a shared key on the ai-accounts entry) and the route serves.'
}

/**
 * A provider's plan as a plain name. Providers report either a name written for people ("Pro+", "ChatGPT Team"),
 * kept as it is, or an id ("individual-pro", "pro_200"), which reads as words here: "Individual Pro", "Pro 200".
 */
const planLabel = (plan: string): string => {
  const trimmed = plan.trim()
  if (!/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/u.test(trimmed)) return trimmed
  return trimmed
    .split(/[-_]/u)
    .map(word => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join(' ')
}

/** The account kind and plan names the accounts page shows, and whether a kind routes models. */
export class AccountLabels {
  static readonly routedKind = routedKind
  static readonly connectHintFor = connectHintFor
  static readonly planLabel = planLabel
}
