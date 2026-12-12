# AI Accounts

![The Models tab: the models table, with the account defaults one link away on Settings](docs/screenshots/reference-dashboard-models.png)

[Settings](docs/screenshots/reference-dashboard-settings.png) · [Usage](docs/screenshots/reference-dashboard-usage.png) · [Design-to-implementation checklist](docs/reference-dashboard.md)

![Unavailable quota stays visible in the sidebar](docs/screenshots/sidebar-unavailable-accounts.png)

![A turn stopped by a stalled model stream explains how to recover](docs/screenshots/stalled-stream-recovery.png)

[Stalled-stream advice at 390 px](docs/screenshots/stalled-stream-recovery-mobile.png) · [Fall back on stalled streams setting](docs/screenshots/stalled-stream-fallback-setting.png)

![The status strip: one compact segment per account (glyph, short name, meter, % left, reset time) as many as fit, then +N; the popover lists them by provider, least left first](docs/screenshots/status-strip-quota.png)

In the frame's status strip each account is one compact segment, glyph · short name · 28 px meter · "51%", in the
account order (b:hbtt): neutral, amber at 15% left or less, red "limit" once reached; an account that is off is dimmed,
reads "off" and folds into `+N` first. Each segment ends with its binding window's reset, muted and compact on the same
line (b:jaz6): "CC1 51% · 1d 21h", "CC3 limit · 2h 40m". The tooltip gives the full name and every window with its own
reset ("Weekly limit: 51% left · resets in 1 d 21 h · Thu 03:00"). As many segments as the strip leaves room for
(measured against its other items): healthy accounts drop their reset first, limited and low ones keep it, then `+N`.
**Show reset times in the status bar** (`showResetTimes`, on) turns the times off. Right-click › Pin to the status bar
makes the strip a filter (`usageStripPinned`): only pinned accounts are segments. The phone pill names at least three
("CC1 10% · CC2 12% · CC3 limit 2h 40m +3"; a reset only at the limit); its sheet lists every account with its reset.

AI Accounts runs several subscription accounts side by side. Codex, Claude,
Antigravity (Google AI plans), Mistral, Mistral Vibe CLI, OpenCode Go and Command Code accounts each become their own
route in the model picker. GitHub Copilot connects through GitHub's device-code OAuth flow. Cursor
accounts only track identity and quota: DSH has no Cursor agent runtime, so
Cursor sessions run outside DSH.

Reusable views are **AI Accounts: Accounts**, and, when `@dshfiles/usage` is not loaded, **AI Accounts: Usage history** and **AI Accounts: Quota forecast**; with usage those two are views of **Observe › Usage › Quota** (ai-accounts provides them through its `quota-views` contract), and the account page's Usage tab opens Usage › Quota for that account. In Workbench, the sidebar quota contribution is **AI Accounts: Preview**; an AI Accounts-only footer action aggregate is **AI Accounts: Controls**.

## Use an account for the current thread

Requires the owned Session-controller bundle alongside AI Accounts. It adds the guarded thread-local Host contract; an older or stock-only controller remains usable for other account features but cannot perform this handoff.

![Thread-local account confirmation](docs/screenshots/thread-account-switch.png)

Right-click an account in the sidebar and choose **Use this account for this thread** (keyboard: focus the card and press **Shift+F10**). Review the account and model, then confirm. **Cancel** changes nothing. The conversation and its history stay in place; there is no model-picker reselection, automatic message, or silent resume.

The preview retains the exact current model if the target offers it. Otherwise it shows the deployment-default model when offered, or explicitly labels the first model in the target account's preferred order. Compatible reasoning effort is retained; otherwise the account/model's supported default applies. Hidden models are not offered. An in-flight request is unchanged; the new choice applies to upcoming requests. Queued waking input must settle first, and a stale preview must be reviewed again.

![Explicit preferred-model fallback when the current and deployment-default models are unavailable](docs/screenshots/thread-account-preferred-model.png)

The choice is local to this thread and survives reload/replay. It takes precedence over Priority/round-robin/balanced distribution without changing account order or global model defaults. Normal recovery can still select a compatible account if the chosen account cannot serve. A late retry or fallback restoration cannot overwrite a newer explicit choice. Choose another card to switch back, or use the ordinary model picker to clear this explicit preference.

For a large conversation, available native metering can offer **Consider compacting this long thread** with an estimated input size and target context window. This is advice, not billed usage or guaranteed savings: account caches may differ, summarization costs tokens and can omit details. The account switch itself does not compact anything. Existing native automatic-compaction settings still apply when later requests are prepared; this feature does not disable or change that policy. Use native `/compact` only when desired. Both native automatic and manual compaction may use the configured summarizer or previous request account, not necessarily the newly selected account. The transcript stays available, but no supported undo for compaction is promised. Missing metering simply omits the advice.

![Measured, optional context advice](docs/screenshots/thread-account-context-advice.png)

A waiting quota continuation stays waiting. Selecting an account does not send its stored recovery prompt or change its automatic-retry choice; explicit **Resume** uses the current selection unless a separate model override is supplied. Archived/runtime-owned subagent threads and inaccessible targets are refused. An older Host without the new contract shows an unavailable preview rather than starting work.

Agent parity uses the same scoped API: `ai_accounts_preview_thread_switch` and `ai_accounts_switch_thread`. Agents may target only their own Session; writes require the user's request and the exact preview revision/target. Other Host plugins use the published `ai-accounts-thread` contract instead of duplicating routing or schemas.

### Verify the handoff

Use the pinned project Node and the raw stock-core/system-Chromium overrides described in `verify-dsh` when the local launcher rewrites HOME or bundled Chromium is unavailable. Build before starting browser checks; source-linked fixtures must not be rebuilt during a journey.

```sh
pnpm --dir plugins/@dshfiles/ai-accounts test --maxWorkers=2
pnpm --dir plugins/@dshfiles/session-controller test --maxWorkers=2
pnpm --dir tooling/dshx run features:check
node scripts/native-fork-diff.mjs session-controller
pnpm --dir tooling/dshx exec bddgen test --config=playwright.e2e.config.ts
DSHX_E2E_PREBUILT=1 DSHX_E2E_PREWARM=0 pnpm --dir tooling/dshx exec playwright test --config=playwright.e2e.config.ts ai-accounts.feature.spec.js --grep 'Switch the current thread account'
```

The focused journey exercises actual UI and public API responses, fake-provider account keys, preferred-model fallback, optional native context advice, exact Session identity and scratch-only restart persistence. The catalog reach requires both `@dshfiles/ai-accounts` and `@dshfiles/session-controller` in `dshx dev up`; it seeds a synthetic thread, then opens the real context menu and confirmation. Native automatic compaction on later turns is distinct from this action's no-request/no-compaction guarantee.

## Enable or disable accounts from the preview

![Disabled accounts stay visible with a quick enable toggle](docs/screenshots/sidebar-disabled-accounts.png)

Disabled saved accounts stay in the sidebar preview with their measured percentage and reset time visible in grey. A small **OFF** label sits beneath the account name without adding a row or changing the card height. Click the card to open the usage popover, then use its **Enable account** toggle to change routing availability without opening Settings. The toggle uses the same Switch component, blue enabled state and saved-account operation as Settings, preserves account order and profile fields, and shows pending or failed saves without pretending an unsuccessful change took effect. Disabled cards remain clickable for management but cannot be chosen with **Use this account for this thread**.

Disabling is not hiding: **Hide** in the context menu still removes a card from the preview until **Show** or **Show all hidden** is used. Quota visibility is separate from routing availability: measured windows remain visible while OFF, but the account is not used for model routing or chosen as the most critical enabled account. Missing quota still shows its ordinary unavailable status rather than an invented percentage. Enabling does not sign in, send a message, change the thread model or resume work. Agent parity remains the existing `ai_accounts_save_account` tool; there is no separate enable-state store.

## Usage freshness and refresh

![A failed provider keeps its last reading, says why and offers Retry](docs/screenshots/usage-refresh-failure.png)

Every quota card says how current it is. **Updated 3m ago** is the time that provider last answered, per card: a failed read keeps the last good figures under their original time, names the provider's reason, and offers **Retry**. If the whole sweep fails, the popover, Usage › Quota views and the account page show a notice with the reason and **Retry** beside the last reading.

**Refresh** always bypasses the Host's 30-second sweep cache. Claude's usage endpoint rate-limits after a few calls a minute, so one Claude reading is deliberately shared for two minutes, and a 429 waits for `Retry-After` (or 10 minutes). A refresh inside either hold reuses that reading: the card keeps its real age and shows **Next reading in 1m**, and a 429 replaces **Retry** with that time, because a retry could not reach the provider.

The page polls in the background on the configured interval and reads again when it returns to the foreground; that read uses the Host's shared sweep, so it can be up to 30 seconds old.

## Quick setup and account workspace

The small **AI account settings** button beside **+** in the sidebar account strip opens the AI Accounts page. It closes an open quota popover without starting sign-in or changing the active chat.

![Sidebar account settings shortcut](docs/screenshots/sidebar-account-settings.png)

Active, limit-reached and reserve states paint the same full-height sidebar button, rather than a shorter status badge inside it. An active exhausted account keeps its red status background and active outline.

![Equal-height sidebar account cards](docs/screenshots/sidebar-account-card-heights.png)

Use **Add account** on the page, or the trailing **+** in the sidebar account preview. Both open the same setup without changing the active chat. Choosing a provider prepares a private, provisional connection—not an account-list entry. The Host saves and enables the account only after its selected sign-in check succeeds. Keyed/provider metadata checks are remote and read-only. Claude subscription checks are delegated to the official CLI's local authenticated-configuration status, not presented as remote token validation. Merely typing/storing a key or receiving an approval code does not add an account.

The dialog presents only the common sign-in choices. Claude uses **Claude account** or **API key**; existing credential references and custom CLI homes live under **More options**. Token import is under **Import from Secret Catalog**. Click the pencil beside a new account's name to edit it before connecting. Enter saves the pending name; Escape or **Cancel name edit** discards only that name edit. Names are trimmed (1–120 characters) and do not change route slugs, credential references or login paths. Existing saved accounts are renamed in Settings.

**Cancel**, the close button, Escape outside the name editor, failed verification and expiry add nothing. There is no **Finish later** account draft. Candidates never enter normal account reads, sidebar quota sweeps or model routes. Previously saved accounts are not automatically removed if their credentials later expire.

- **Claude subscription:** choose **Claude account**; no API key is required. Keep a new private home, select **More options → Use default Claude Code login**, or apply a custom `CLAUDE_CONFIG_DIR`. Copy the exact shell-quoted sign-in command and run it on the Host if needed. The unmodified official CLI checks its login configuration with the selected directory and supported Host environment, including `CLAUDE_CODE_OAUTH_TOKEN`. This local status is not a remote validity check; quota is optional. DSH neither intercepts Claude.ai OAuth nor refreshes its credentials itself.
- **Claude setup token or API key:** choose **API key**, import a Catalog entry, or select **More options → Use existing credential**. The token path does not require installing Claude Code. Verification sends a fixed synthetic request to Anthropic's official free, nongenerative token-count endpoint—never a paid inference request or another provider origin. Actual setup-token permission for that endpoint remains unverified; denial is not bypassed by switching identities. API keys retain separate API billing.
- **Codex:** keep official browser/device sign-in or select **Existing login**. **Existing or custom CLI home** restores the shared-home and distinct authentication-overlay fields before saving. Linking verifies the selected existing overlay without copying/deleting user auth. Device sign-in explicitly stages a new login and adopts it only after accepted completion, with replacement consent. Custom equal shared/overlay paths remain rejected; the generated private pair retains its managed policy. DSH does not install the CLI.
- **Command Code and Cursor:** choose a new key/token, an existing credential reference, or the existing `cmd login` / `cursor-agent login`. An explicit CLI choice remains pinned after saving and ordinary settings edits; it does not become a default environment-key fallback. Command Code base settings remain available in every mode. **Cursor** is still quota-only, never a DSH model route.
- **Mistral (Le Chat / Vibe plan):** choose **Mistral Vibe login** to run the official Vibe CLI (`vibe-acp` by default, using your `vibe --setup` login) so requests draw your **Vibe & Studio allowance** instead of API credit, or paste/import an API key from chat.mistral.ai/code/extensions or console.mistral.ai to use the Mistral HTTP API. See [Mistral subscriptions](#mistral-subscriptions).
- **OpenCode Go:** paste/import a key or reuse an existing named credential, including `OPENCODE_API_KEY`. OpenCode CLI OAuth is not a supported path in this integration.
- **GitHub Copilot:** device OAuth remains provisional in Host memory until checked completion. Unlimited or nondisplayable quota no longer causes a valid authenticated connection to be rejected.

Keys stay in memory until their selected check succeeds; the account file stores only credential references. Empty/malformed/unauthenticated provider responses are not proof. Authenticated exhausted, unlimited or unavailable numeric quota is not itself a login failure. Switching methods never silently falls back from a missing named key to another CLI or environment identity.

The page follows the three supplied design references: an account rail with search/Add, branded compact rows, status/routing controls and expandable section shortcuts; a matching **Models**, **Settings**, and **Usage** detail pane. Names can be edited from either pencil or Settings. Models uses a searchable five-row table with favorites, reasoning, picker visibility, source badges, ordering menus and an expansion control. Provider inheritance pauses—not deletes—account customizations. Supported account-wide reasoning defaults apply below explicit per-model/request overrides. Settings presents observed account details, copyable DSH route ID, same-provider priority, reauthentication, and collapsed **Advanced settings**.

Usage queries the Usage plugin's ledger for the exact recorded serving-account route, including previous-period comparisons, requests/tokens/list-price estimates/mean latency, a chart and model/day/recent-request tables. Unknown usage/pricing stays unknown; old Hosts cannot fall back to unscoped totals. Subscription quota/history remains a separate disclosure. Native provider rows are visually integrated but retain their own plugin-owned configuration and credential boundaries.

![Shared quick account setup](docs/screenshots/quick-account-setup.png)

[Verification commands, coverage and auth boundaries](docs/quick-setup-verification.md).

[Mobile setup](docs/screenshots/quick-account-setup-mobile.png) · [Earlier account lifecycle layout](docs/screenshots/account-lifecycle.png).

### Sidebar priority and current chat

The page and usage tiles share one Host-owned priority order. Drag a tile or use its move menu to update real same-provider priority; page moves update the preview too. The trailing **+** is never draggable. Hidden/disabled accounts are preserved. A move does not change cross-provider fallback chains or interrupt an in-flight request. Old cosmetic `usageOrder` preferences are ignored rather than silently promoted to priority. Failed/stale writes are shown and reconciled with the Host.

Every enabled, non-hidden account stays in the sidebar even when quota cannot be read. Rejected credentials show **Sign in again**; other missing quota shows **Quota unavailable**, with the provider's explanation in the tooltip and visible usage card. Signed-out usage cards include **Reauthenticate**: it closes the popover and opens the existing account's sign-in setup without navigating away or starting provider login automatically. Saved Codex browser reconnects offer **Continue with Codex**, not another check of rejected local credentials; replacement occurs only after successful approval. A failed attempt offers **Start again** for the same account. Cancelling preserves that account. Missing data is never represented as 0% or 100%. Only accounts explicitly hidden by the user go behind **hidden by you**. Saved credentials on the accounts page indicate local availability, not provider-verified validity.

The highlighted tile follows the foreground chat's **actual wire account**, including distribution and failover—not merely model selection. Running chats mark the current attempt; idle chats show **Last used by active chat** for the last successful account. A visible quota-unavailable active account keeps its status tile; an intentionally hidden active account gets a compact source chip. Unknown/old Hosts and native routes never get a guessed highlight. Only metadata is retained, for at most 2,000 chats and 90 days. Older chats remain unknown until a qualifying request succeeds; title/compaction traffic does not change attribution.

These changes include Host APIs/storage. Applying them to an already running DSH requires a user-managed Host restart. The client tolerates an older Host without pretending new actions succeeded.

### Sign-in and safety boundaries

New Codex and Claude profiles use private homes under the active accounts store, not a copy of the Host user's global login. A managed Codex route slug identifies that home and is read-only in Advanced; change **Display name** to rename it. Existing manually configured overlay homes keep their original containment checks. Managed Codex login stages official CLI output in a private directory, checks permissions, links, current profile and previous-auth fingerprint, then atomically adopts a successful login. Failure, expiry and cancellation do not overwrite the previous credentials. Cancellation invalidates the provisional operation before asynchronous cleanup; late responses cannot publish it. A verified commit already accepted by the Host cannot be undone by closing the dialog. Native credential storage and account-file persistence are not one transaction: if the latter genuinely fails after a unique native key was written, an unreferenced private credential can remain, but no account entry is added. Cleanup never blindly deletes a potentially concurrent credential writer.

Agent tools share the setup/save/order APIs. Starting or cancelling sign-in requires a user request; cancellation has an explicit opt-in. Device codes and approval URLs are returned only to the browser, never raw agent/plugin responses. There is no intercepted Claude.ai OAuth or fabricated token-validity control.

**Sign out** (in the account actions menu, ⋯) is a separate, explicitly confirmed operation that preserves the account profile and preferences. Supported scopes are an exact private Codex home, an exact Claude Code directory, an account-owned Copilot grant, or a sole-account private DSH key reference. Unsupported shared/global CLI logins and externally owned references show the reason in the confirmation, with Sign out disabled, instead of deleting outside credentials. Codex logout uses the official CLI and an unsigned private tombstone to prevent shared-home reseeding. A canonical-home owner excludes materialization and the complete token-refresh read/modify/persist sequence during logout; metadata/login changes share an account operation guard. Filesystem ownership, permissions and link guards are checked before mutation. Automated verification uses fake executables only; no real provider sign-out is claimed.

Automated verification uses fake CLI/device responses and a loopback provider. It does not approve real OpenAI/GitHub consent. Installed official CLI compatibility and real provider approval remain separate, human-dependent checks. The third-party Claude.ai OAuth boundary follows [Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance.md); this plugin keeps the unmodified official CLI path separate.

## Providers

| Kind           | Login                                                                                                                                                    | Model route | Quota                                                                                                                       |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------- |
| Codex          | **Continue with Codex** in quick setup (official CLI device approval); existing CLI login remains supported                                              | yes         | 5-hour and weekly windows, banked resets                                                                                    |
| Claude         | `claude auth login` under the account's `CLAUDE_CONFIG_DIR`; an optional `claude setup-token` in DSH credentials or the Host environment serves requests | yes         | 5-hour, weekly, weekly Opus/Sonnet, extra usage spend vs monthly cap (`/api/oauth/usage`)                                   |
| Mistral        | Mistral Vibe login (`vibe --setup` in `VIBE_HOME`, runs `vibe-acp` by default), or a key in DSH credentials or the Host environment (HTTP) | yes         | Vibe & Studio allowance on CLI login, or monthly API credit and Vibe & Studio allowance on API key, from `/v1/billing/budget` (best effort) |
| Vibe CLI       | the `vibe` CLI's own `vibe --setup` login in the account's VIBE_HOME; requests run the CLI, never HTTP                                                   | yes         | Vibe & Studio allowance from `/v1/billing/budget`, read with the CLI login's key                                            |
| OpenCode Go    | key in DSH credentials or the Host environment                                                                                                           | yes         | rolling, weekly and monthly windows                                                                                         |
| Command Code   | key in DSH credentials or the Host environment, or `cmd login`                                                                                           | yes         | 5-hour and weekly window limits (`/alpha/billing/credits`)                                                                  |
| GitHub Copilot | GitHub device-code OAuth; grant and refresh token stay in DSH credentials                                                                                | yes         | premium requests and chat, from GitHub's internal `copilot_internal/user` (what GitHub's Copilot clients read; best effort) |
| Cursor         | `cursor-agent login`, or a token in DSH credentials or the Host environment                                                                              | no          | included usage for the billing cycle (undocumented dashboard endpoint)                                                      |

GitHub Copilot sign-in opens GitHub's device authorization page and shows a
short code in AI Accounts. Each account's OAuth grant is stored as a DSH
credential record, separate from `accounts.json`; the plugin refreshes tokens
through pi-ai and offers the Copilot models returned for that subscription.

### Codex models and context windows

A Codex account lists the models its plan exposes. The Host reads
`GET https://chatgpt.com/backend-api/codex/models` with the account's own
ChatGPT login, the same endpoint Codex CLI reads. A stale login is refreshed
through the same path requests use. This happens at Host start and each time
the account's **Models** tab opens (`ai_accounts_catalog`). Only models the
backend marks `visibility: "list"` appear; hidden ones (`gpt-reserve`, review
helpers) never do. pi-ai's static Codex models stay listed. The backend's
`context_window` replaces the static window, and a model pi-ai does not know
yet becomes a full `openai-codex-responses` model (128k output, the reasoning
levels of its family). If discovery fails, the account keeps its previous or
static list. The Host log says why, with the next step: reopen **Models** to
retry, or sign in again if the login expired.

Each model's **Context window** column in **Models** raises or lowers the
window DSH uses for that model on this account. The choices go up to the
backend's `max_context_window` (for example, `gpt-6.2-astra`: default 272k, max
872k). The window changes when DSH compacts and how much a request may carry. A
larger window uses more of the plan per turn; pi-ai prices input above 272k at
a higher tier. **Default** removes the override. Overrides are stored per account as
`contextWindowOverrides` in the accounts file. They apply even while the
account inherits the provider's model settings. A value above the backend
maximum is saved as that maximum. Agents read the windows with
`ai_accounts_catalog` (`context 272k (max 872k)`) and change them with
`ai_accounts_set_context_window` (`contextWindow: null` restores the default)
only when the user asks. Accounts in one fail-over pool must use the same
window for a model, or they stop counting as compatible for it.

The plugin reads Claude Code's login but never refreshes it. When that token
expires, run Claude Code once on the account. Quota needs the interactive
login, because a setup token cannot read usage.

### Claude extra usage

![Claude extra usage under the plan windows](docs/screenshots/claude-extra-usage.png)

When Claude reports `extra_usage`, the Claude card shows an **Extra usage** meter
under its plan windows: what pay-as-you-go spend used this month against the
monthly cap (for example `$12.34 of $50.00`), the percent of the cap, and the
reset date when Anthropic reports one (it currently does not, so the card says
"monthly, no reset date reported"). Amounts arrive in cents and are shown in the
reported currency (USD when none). A reached cap says to raise it in Claude
settings → Usage; a disabled one shows **Extra usage off**. Enterprise
spend-only accounts with no plan windows show only this meter instead of
"Quota unavailable". An absent or malformed block is ignored and the plan
windows still show. The same `extraUsage` object (`enabled`, `used`,
`monthlyLimit`, `currency`, `percentUsed`, `resetsAt`) is in the
`ai_accounts_quota` agent tool output and in each recorded quota history point
(`ai_accounts_history`).

### Stop at the plan limits

A provider reports extra usage on its card only where it may bill it. Each account
whose quota carries that meter gets a **Use extra usage** switch, on the account
card in the quota popover and in the account's Settings tab. It is **off by
default**, because on it spends money.

With it off, a reading whose session or weekly plan window is spent marks the
account exhausted instead of letting the next request draw overage: the account
row says **Plan limits spent**, request routing skips the account and fails over
to another enabled account that offers the same model, and a turn that would
still run on it stops before it can spend anything, with one message naming the
spent window, the reset time, the switch to turn on and the alternative of
switching the thread to another account. The block lifts at the reported reset,
or after 15 minutes when the provider reports none, so a stale reading cannot
wedge an account. A spent model-scoped window (Claude's Weekly Opus or Sonnet)
or a spent Luna Reserve window is not a spent plan: another plan window can
still serve the account. A provider that reports extra usage off, or none at
all, is never blocked by this rule; its own error stays in charge.

The guard works from the **last quota reading**, so it is as fresh as the sweep:
30 seconds of shared cache, and one minute by default on the usage surfaces. A
request can still start a few minutes into overage between readings. Only the
Agent's own steps are stopped; a side request (thread title, compaction) still
follows its routed account.

Agents change the same setting with the `ai_accounts_set_extra_usage` tool,
which runs only when the user asks. It is stored in the accounts file as
`useExtraUsage` next to the other per-account settings. A quota card carries
that gate as `useExtraUsage` beside the provider's own reading
(`usage.extraUsage.enabled`): they are independent, so a provider that keeps
reporting its extra usage on is not the DSH switch turning itself back on.

Cursor publishes no usage API,
so the plugin reads the dashboard's own endpoint. If Cursor changes that
endpoint, the card reports "unsupported" instead of a guessed number.

## Mistral subscriptions

A Mistral subscription (Le Chat Pro, Team or Enterprise, or a Vibe plan) is not a separate credential: it is an
ordinary Mistral API key, and the organization's plan decides whether a request draws the plan's included monthly
allowance or pay-as-you-go credits. This follows Mistral Vibe itself and the community
[opencode-mistral-vibe](https://github.com/thorstenkramm/opencode-mistral-vibe) plugin; opencode, pi and t3code have no
other Mistral subscription path (t3code and Zed run Vibe over ACP instead).

- **Login.** **Mistral Vibe login** (`authSource: "cli"`) runs the official Vibe CLI with the account's `VIBE_HOME`
  (default `~/.vibe`), using the login `vibe --setup` → **Launch browser** stored in `$VIBE_HOME/.env` or the macOS
  Keychain (`ai.mistral.vibe`, legacy `vibe`). A named key reference (`API key` / `Use existing credential`) never falls
  back to the Vibe login. DSH does not implement Vibe's undocumented browser sign-in or its OIDC client.
- **Requests.** Like Claude Code accounts, transport follows the login method:
  - **Mistral Vibe login** (`authSource: "cli"`, empty `apiKeyEnv`) runs the official Vibe CLI (`vibe-acp` by default so
    DSH tools are bridged over MCP; switchable to **Headless CLI** under **Runtime paths → Bridge**). Requests therefore
    draw the plan's **Vibe & Studio allowance** (`vibe_budget`), never the API credit.
  - **API key / credential reference** uses pi-ai's Mistral HTTP transport (`https://api.mistral.ai/v1/chat/completions`
    with `x-affinity` for prompt caching). Every plain API-key request draws the plan's **API credit** (`api_budget`) or
    pay-as-you-go, never the Vibe & Studio allowance: Mistral bills attribution to the client, not the model (verified
    2026-11-27 against `/v1/billing/budget`).
- **Models.** On **Mistral Vibe login**, the route exposes the Vibe CLI catalog (see [Mistral Vibe through the Vibe CLI](#mistral-vibe-through-the-vibe-cli)).
  On an **API key / credential reference**, it uses pi-ai's Mistral catalog — including DeepSeek V4.1 Flash 1017
  (`deepseek-v4-1-flash-1017`), which pi-ai lists since 1.5; an older pi-ai gets it from our own entry, with the limits
  and price its model page documents — plus the Vibe plan catalog (`/v1/model-catalog?surface=vibe-code`, e.g.
  `mistral-vibe-cli-latest`), falling back to the documented `/v1/models`; only tool-capable chat models are offered,
  each with the context window and image input Mistral reports for it. Large 4, GLM 5.3 Flash and DeepSeek V4.1 Flash
  always offer image input, as their [model pages](https://docs.mistral.ai/models/) document, even when the catalog
  leaves it out.
- **Reasoning.** Each model offers the `reasoning_effort` values
  [Mistral accepts](https://docs.mistral.ai/studio/conversations/reasoning): Large 4 low/medium/high; GLM 5.3,
  GLM 5.3 Flash and `zai-glm-latest` low/high/max; DeepSeek V4.1 Flash low/high/max (undocumented, as a live account
  serves it). None of them accepts `none`, so they offer no Off and a request without an effort omits `reasoning_effort`.
  Other models keep pi-ai's catalog levels.
- **Quota.** Read from `/v1/billing/budget` (plan name from `/v1/billing/subscription`, best effort):
  - On **Mistral Vibe login**, the card tracks only the **Vibe & Studio allowance** (`vibe_budget`), so a spent API
    credit never marks the CLI route rate-limited.
  - On an **API key / credential reference**, the card shows both included buckets — **API credit** (`api_budget`) and
    **Vibe & Studio allowance** (`vibe_budget`) — with the tightest bucket deciding the card's status.
  A key without a plan allowance, or a member without the usage permission, shows **Quota unavailable**, never a guessed
  percentage.
- **Sign out.** Not offered: the key belongs to Mistral Vibe or your credential store. Revoke it in console.mistral.ai.

## Mistral Vibe through the Vibe CLI

A **Vibe CLI** account publishes a second Mistral route that runs the official `vibe` CLI instead of sending HTTP. It
exists for one reason: a Mistral plan bills two included buckets, and a plain API-key request always draws the **API
credit**, while only the Vibe CLI itself draws the **Vibe & Studio allowance**. With the API credit spent, this route
keeps work moving on the same plan. Verified on 2026-11-27: one headless `vibe` turn left `api_budget` at 100 % and
moved `vibe_budget` from 0 % to 0.00336 %.

- **Install and sign in.** Install the CLI on the Host (`vibe --setup` → **Launch browser**). The login lives in the
  account's **VIBE_HOME** (empty means `~/.vibe`), which is also where the CLI keeps its config, catalog cache and logs.
  DSH never reads, copies or prints that credential; the CLI process uses it in place.
- **Context window.** The route publishes where the CLI compacts its own session
  (`auto_compact_threshold`, 400 000 tokens for the 1M-token models and the CLI's default elsewhere), not the model's
  raw window. The CLI drops the span it summarized and keeps going, so a wider window would leave DSH triggering its
  own checkpoint at 80 % of 1 048 576 — a size a Vibe thread does not reach — while the conversation the model sees has
  already lost its start. A per-model context window override in Settings still wins.
- **Headless CLI (default).** Each DSH step spawns one
  `vibe --prompt-file <transcript> --output streaming --output-dir <tmp> --model <id> --system-prompt-file <DSH prompt>`
  process in a private temporary workdir, with `--approval-policy ask` (a headless turn has nobody to approve a tool, so
  an unapproved call is denied) and `--max-turns 4`. The next step replays the transcript as text, so a step always sees
  the conversation DSH holds. An inherited `MISTRAL_API_KEY` is removed from the child environment, because Vibe reads
  the variable before its own login and that would bill the API credit instead.
- **ACP host tools (opt in).** In the Vibe account's **Runtime paths → Bridge**, choose **ACP host tools**. Agents can
  make the same change through `ai_accounts_save_account` with `draft.bridge: 'acp'`. One `vibe-acp` process per thread
  receives DSH tools over MCP (Vibe names them `mcp_dsh.<tool>`). Vibe's permission request only admits the MCP
  call; DSH's normal executor then applies the calling session's exact sandbox and approval policy and returns the
  result to Vibe. Disabling prompts does not deny otherwise permitted calls.
- **Vibe's own tools.** Vibe 3.1.5 lists its `write_file`, `edit`, `bash` and `run_typescript` whatever the agent
  profile says, but denies (`Tool execution denied by approval policy`, without asking DSH) any builtin the profile's
  `enabled_tools` leaves out. The managed profile therefore lists `bash`, `write_file` and `edit` beside the read-only
  builtins. DSH runs Vibe in its `ask` mode and answers each request the way the calling session (a subagent inherits
  its parent's) treats a native tool: reads run; under `danger-full-access` everything runs without asking; under
  `workspace-write` a `write_file`/`edit` whose file (symlinks resolved) lies inside the session's writable roots runs;
  any other write or command (which DSH cannot sandbox) asks the session, and a session with approvals off denies it.
  Vibe's own resolver may still run a command it deems read-only (such as `uname`) without asking. Vibe offers its
  builtins up front and DSH's tools only through `search_tool_functions`, and its builtins run in an empty private
  folder, so the managed profile appends a short "Tools on this route" section to DSH's instructions telling the model
  to use `mcp_dsh.bash`, `mcp_dsh.write`, `mcp_dsh.edit` and the other bridged tools DSH offers for project work.
- **Vibe ACP preferences.** Under Settings → AI Accounts → Mistral Vibe ACP, **Vibe builtin approvals**
  (`vibe.acpApprovalPolicy`) follows the calling session (`session`, default) or asks the session before every Vibe
  builtin, reads included (`ask`). **Only use DSH tools** (`vibe.strictTools`, off by default) denies every Vibe
  builtin. Changes apply on the next model step. Neither setting changes DSH tool permissions. Vibe keeps its private
  working directory; use DSH tools for paths relative to the thread workspace.
- **Reset/recovery.** The generated `agent/.vibe/agents/dsh.toml` lives under the Host temporary directory in
  `dsh-vibe-acp-*`, not in VIBE_HOME. It is reused while the settings and prompt are unchanged and removed when the
  process stops. Switch the account away from ACP to reset it. If Vibe cannot write its own home, make VIBE_HOME
  writable or choose **Headless CLI** explicitly; DSH will not silently fall back to a route that does not use DSH tools.
- **Models.** The CLI's own catalog (read from `$VIBE_HOME/model_catalog_cache.json`, Vibe 3.1.5): **Mistral Large 4**
  (`mistral-large-4`, `mistral-large-4-0-3`), **Mistral Medium 3.5** (`mistral-medium`, `mistral-medium-3.5`,
  `mistral-vibe-cli-latest`), **GLM 5.3** (`glm-5-3`, `zai-glm-5`, `zai-glm-latest`), **GLM 5.3 Flash**, and **DeepSeek
  V4.1 Flash 1017** (`deepseek-v4-1-flash-1017`). Each keeps the context window, image input and thinking levels the
  CLI lists for it (`--thinking`), so an effort the model does not offer is not sent. Aliases resolve to the model id the
  CLI accepts.
- **Usage.** Headless reads tokens and cost from `export.json`; ACP reads them from `usage_update`. The Vibe CLI
  card tracks only the Vibe & Studio allowance from `/v1/billing/budget`. A spent API credit does not affect it.
  ACP also records `vibe describe` and `vibe prompt` spans without home paths, prompt text or model IDs.

## Claude through the Claude Code CLI

A Claude account on its Claude Code login (no key variable) runs its requests through the official `claude` CLI, not
the Messages API. A Team or Max seat's allowance covers only requests Claude Code itself makes: the same OAuth token
sent over HTTP is billed to the organization's extra usage, and once that monthly cap is reached every request fails
with a 429 "monthly spend limit" while the seat still has quota. Through the CLI, the request reports
`isUsingOverage: false` and counts against the seat's 5-hour and weekly windows.

Each DSH conversation drives one `claude -p` process (stream-json in and out) with DSH's system prompt, no built-in
tools, no setting sources and an empty working directory, so local settings, hooks and CLAUDE.md files stay out. DSH's
tools reach Claude through a small MCP server the plugin starts per process: a tool call is held, the DSH step ends
with `toolUse`, and DSH's tool result releases it, so the same process continues the turn and keeps its prompt cache.
A new user turn goes to the same process; a process whose transcript diverged (an edit, a compaction, a Host restart)
is replaced by one that receives the transcript so far as text. Idle processes stop after 30 minutes, and at most six
run at once. `src/claude-cli.ts` holds the transport; a setup-token or API key keeps the Messages API.

## Google AI plans through the Antigravity CLI

![Connect an Antigravity account with the official agy sign-in](docs/screenshots/antigravity-accounts.png)

> **Use at your own risk.** Google does not support driving `agy` from another client, so this route depends on the
> CLI as it ships today and may stop working at any time.

Google serves its individual plans (free, Google AI Pro, Google AI Ultra) to coding agents only through its own
[Antigravity CLI](https://antigravity.google/docs/cli/acp/), `agy`: Gemini CLI
[stopped serving them](https://github.com/google-gemini/gemini-cli/discussions/28017) on 2026-06-18, and reusing a
Google login outside Google's own client gets accounts suspended. An **Antigravity** account therefore never reads,
copies or replays the Google login. It runs `agy acp`, the Agent Client Protocol server Google documents for editors,
and lets that process talk to Google, the same way Claude accounts run the `claude` CLI.

- **Install and sign in.** Install the CLI on the Host (`curl -fsSL https://antigravity.google/cli/install.sh | bash`),
  then run `agy acp --login`: it prints a Google link, and the page it lands on shows a code to paste back. The login
  lives under `$HOME/.gemini`. A second Google account gets its own folder in **HOME for agy**, signed in with
  `HOME=<folder> agy acp --login`.
- **Models.** Whatever the account's plan offers, read from `agy` itself when the account is read: one ACP session is
  opened in a scratch folder, nothing is prompted, and each model's thought levels are read by selecting it (Gemini 4
  Argon stops at High, for example). The plan name (`Google AI Pro`, `Antigravity Starter Quota`…) shows on the account.
  Gemini 4 needs Google AI Pro or Ultra; the free tier offers Gemini 3.8 Flash and the third-party models Google adds to
  it.
- **Requests.** Each DSH conversation drives one `agy acp` process with its own private `--gemini-dir`, so the
  conversation's files, settings and history stay out of the user's own `agy`, and are removed with the process. A
  custom agent in that folder carries a neutral DSH system prompt and turns off Antigravity's built-in tools
  (`tools: []`); DSH's tools reach the model over the same MCP bridge Claude uses (`src/cli-bridge.ts`), and a held call
  ends the DSH step with `toolUse` until DSH's result releases it, inside the same ACP prompt. The model and thought
  level are set with `session/set_config_option`; a level the model does not offer falls back to the closest lower one.
  Thought summaries stream as thinking, and the turn's tokens and cache reads come from the prompt result.
  `src/antigravity-acp.ts` holds the transport; `src/antigravity-processes.ts` runs `agy` on the Host's DSH subprocess
  spawner, which stops the ACP front and its session worker together.
- **System prompt.** Google answers 429 RESOURCE_EXHAUSTED to the harness identity and to the dev context that names this
  checkout and its Web GUI. The route sends a neutral opener and leaves those two paragraphs out; every other
  instruction DSH gives the model stays.
- **Quota.** ACP exposes no quota, so the card names the plan and points to `agy` → `/usage` instead of guessing.
- **Sign out.** Not offered: run `agy` and type `/logout`.

## API keys

For every selected keyed account, **Set up key…** opens a setup dialog even if
its reference is blank or already has a value. New accounts get a suggested
account-specific reference such as `OPENCODE_GO_WORK_API_KEY`; **Use suggested
key name** fills it when needed. The field names the credential source, not the
key value. Enter a key in the dialog or import one from Secret Catalog. A manual
save replaces the value in DSH's writable credential store; a read-only
Host-environment value must be changed in the environment and takes precedence
until DSH is relaunched. Credential values never enter AI Accounts JSON or chat.

Secret Catalog is optional. Its import controls appear in the setup dialog when
the plugin is active. Global entries are listed immediately; choose a folder to
browse project/local entries. Imports go directly from the Host into DSH
credentials. When Secret Catalog is unavailable, use the dialog's manual key
field or configure the environment reference yourself.

**Copy accounts file path** in the page toolbar copies the active runtime JSON
path for advanced editing. That file stores account settings and reference names,
not secret values. The checked-in `profiles/web/ai-accounts.json` is only the
seed for a new runtime profile.

Entered keys go straight to DSH's write-only credential controller; managed
credential-store changes are resolved for the next request without restarting
DSH.

The account field stores only the variable name matching `^[A-Z][A-Z0-9_]*_API_KEY$`.
The DSH credential provider is the unversioned secret store fallback; no separate
credential JSON file is needed.

## Quota forecast

The **Quota forecast** panel (its own sidebar row) reads the stored quota
snapshots of every enabled account.

- **Forecast** lays each account over the next seven days in six-hour cells,
  most urgent first. The binding window is the first that runs out before its
  reset, else the one closest to its limit; windows shorter than a day (the
  5-hour session) only govern when nothing longer is reported. A cell is shaded
  by projected use, red where the window runs out, hatched while it stays locked
  until the reset, and dashed once a new window starts. Pace is the use over the
  last day of the current cycle (a quarter of the window for shorter ones),
  falling back to the window average; it assumes that pace holds. Selecting a
  row shows used against even pace, the projection, the lock, and the points
  used per day over the last week against the window's daily allowance.
- **Pace** draws every account on one window axis, from its start to its
  reset, against the even-pace diagonal: the use so far, the projection if the
  pace holds, where it runs out and how long it then stays locked. The ratio is
  the use so far against the share of the window elapsed (1.5x means 72% used
  when even pace would be at 48%). **Past windows** overlays the selected
  account's finished windows from the stored history and says how many ran out.
- **Table** lists the same projection.
- **Coverage** replays five weeks per provider kind with two or more accounts:
  one lane per account plus an "accounts free" lane, and the work hours when
  every account of the kind was spent at once. The current week continues on
  pace. A kind with one account is listed as having no cover.
- **Hand-off** plans the next seven days per kind with two or more accounts:
  each hour goes to the free account whose window resets soonest (quota left
  at a reset is lost), so the bar shows which account to work on, when to hand
  off, and when the kind runs dry. Every account keeps its own current pace;
  the plan does not move work between accounts.

Work hours default to Monday to Friday, 09:00 to 18:00; change them under
Settings › AI Accounts › Work hours.

The panel asks the Host for 36 days of history thinned to one reading per half
hour, keeping every reading where a reset time or a spent window changes. An
older Host ignores the bucket and returns its bounded series.

## Idle prompt cache

![Cache-expired warning in the composer meter line](docs/screenshots/idle-cache-warning.png)

Off by default (Settings › AI Accounts › Idle prompt cache › **Warn before an
uncached send**) until a benchmark shows it saves more than it costs. A provider keeps a
prompt prefix cached for a while after the last request that used it. Message a long thread after that, and the request pays the full input
(or cache-write) rate for every prompt token. Once a thread sat idle past its
route's lifetime, a chip opens the composer meter line: "cache expired · next
send ≈$0.45". Its popover gives the idle time, the prompt tokens the next
request re-sends and their models.dev price against the cached price, and three
choices:

- **Compact first** runs the thread's `/compact` (session-controller
  `sessions.compact`), so the next message carries the summary instead.
- **New thread with a reference** starts a thread in the same folder whose first
  message names this one, with your draft; with no draft it opens with the
  reference in its composer.
- **Send anyway** hides the chip until the thread's next request.

The prompt size is the context ring's (`contextPressure`). The route comes from
`@dshfiles/context-compaction`'s `compaction_threshold`, else from the latest
turn's cost entry. The idle time is the thread list's `updatedAt`, so any later
log write restarts it: the chip errs quiet, never early.

Lifetimes: Anthropic models 5 min, OpenAI and Codex models 10 min (the upper
end of OpenAI's 5–10 min), detected from the models.dev id or the model name.
Other routes stay quiet until Settings › AI Accounts › Idle prompt cache ›
Cache lifetimes names one. **Cache retention** sets what each account route
actually asks its provider for (long or short; unset keeps the provider
default). Both are tables of rules, an account, a model (or All models) and a
value each, with **Edit as text** for the `route/model = value` form
(`route/*` for every model of an account).
`long` asks Anthropic for a 1 h cache, OpenAI's Responses API for 24 h (or its
declared 30 min mode), and nothing for a transport that does not support it.
The chip's lifetime follows that choice: it reports the extended lifetime the
Host declares for the route, so it warns at the real expiry instead of early.
Threads under **From prompt size** (50K tokens by default) stay quiet; **Warn
before an uncached send** turns the warning on or off.

## Editing

Edits save automatically after a short pause by default. A subtle indicator
shows whether changes are unsaved, saving, saved or failed, and a failed save
can be retried. A route slug change saves when you leave the field, so a
half-typed slug never becomes a route. Switch to manual saving (Save and
Revert) under **Settings › AI Accounts**. The same page holds the auto-save
delay, the usage refresh interval, the sidebar and edge surfaces, request
distribution, and the history schedule.

Accounts can also be listed, enabled and edited at the bottom of
**Settings › Models**. Per-account model reasoning defaults are exposed to the
model catalog and picker, and are applied on route selection as well as request
dispatch; an explicit session effort still takes precedence.

Request distribution is one global policy applied within the selected provider
kind and compatible model capabilities; it never mixes unrelated providers or
models. The model
picker and transcript keep the provider you selected while the Host chooses the
account that serves the request; only a fail-over moves the picker (see Failure
recovery). Sticky keeps that account for the conversation
and fails over only while it is unavailable. Priority chooses the first healthy
compatible account in account-list order; move accounts up or down within each
provider group to change that order. Round-robin advances within each compatible
provider/model group, while Balanced favors accounts used least recently.
A thread whose selection names a provider this Host no longer serves (a removed
account) moves to an enabled, healthy account route offering the same model as
the turn starts; the picker shows that route. With no such route the turn stops
with `NO_ADAPTER`: pick a model from a configured provider, or add the account.

## Usage

A usage strip sits above the sidebar foot (the thread sidebar's
`sidebar.footer.above` seat; with the stock sidebar it renders in place among
the footer actions): one meter per account, wrapping onto more lines as
accounts grow. By default, each shows the account's governing window; Settings
› AI Accounts › Windows per account can show every quota window horizontally or
vertically. The collapsed rail always shows one button with the most critical
account. A spent limit draws as a red "Limit reached" pill. Settings › AI
Accounts › Meter shows picks percent left, time to reset, or both (the default)
for the strip and the rail button. Each strip meter carries the account's
short name: the one set beside the account in Settings › AI Accounts (up to six
characters), else its picker tag, else its initials. Settings › AI Accounts ›
Short names in the strip, or the strip's right-click menu (Hide/Show short
names), turns them off. Clicking a meter
opens the popover, which filters by provider and lists one card per enabled
account with quota, each showing its machine, session, weekly and monthly bars,
reset times and snapshot age; accounts with a spent window carry a "Limit
reached" badge and sink below the usable ones until you order them. Accounts
without quota data (signed out, failing) fold into one "N hidden" line that
expands. The grip in the popover's far corner resizes it both ways; wide
enough, the cards sit side by side in a grid, and the size is kept until you
double-click the grip. Strip and popover share one order and one hidden list (Settings › AI
Accounts): drag a meter or card onto another to reorder, or right-click it
(Shift+F10 / the menu key) to move it, hide it, or show every hidden account.
Banked Codex resets can be expanded; spending one stays a manual "Reset usage"
in the Codex app. The draggable edge overlay (off by default; it covers content in
narrow panes, and stays hidden while no account is set up) opens the same popover.

Codex Luna Reserve: the usage read asks for the reserve meter the way the
official client does (`x-openai-codex-luna-reserve: 1`) and shows it as its own
window. It never replaces the ordinary gauges. While a weekly limit is spent,
unreset, and the reserve lasts, requests on that account go out as
`gpt-reserve` (Settings › AI Accounts › Codex Luna Reserve, on by default);
the picker and transcript keep the model you chose.

Failure recovery (Settings › AI Accounts › Failure recovery, behind **Edit**) decides what a
failed request on an account route does, per kind: connection failure
(resets, timeouts, 5xx, Envoy replay-buffer overflow, an overloaded provider such as
Codex's "Our servers are currently overloaded"), rate limit, usage
exhausted, sign-in failure, request too large. The options run in order:
retry the same account (count and doubling backoff), continue on Luna Reserve
(Codex), fail over to the next account of the same provider kind that offers
the model (Priority uses account-list order; other modes use usage-strip order;
hidden accounts are skipped), wait out a declared reset, resend earlier images
as file placeholders, then fail the turn or hand the failure to DSH's own retry
and compaction. Defaults: connection → retry twice, then fail over; exhausted →
Luna Reserve, then fail over; rate limit → fail over, then wait up to a minute;
sign-in and oversized stay with DSH. A fail-over cools the account that failed
and retries the same step on its stand-in: the request keeps the step's model
and reasoning effort and only the account on the wire changes. It also selects
the stand-in for the Session, so the picker and later steps name the account now
serving the conversation; like any picker change, it also becomes the default
model for new Sessions. Switch back from the picker once the failed account
recovers. Each step shows as a retry row in the turn. Large
tool outputs are never trimmed.

### Fast mode

The composer model picker offers Fast mode for supported Codex models. Use **Fast mode by default** in AI Accounts settings to enable it across eligible routes; each thread can still override its own route. The picker shows a lightning bolt while Fast mode is enabled and sparkles otherwise. Fast mode requests may cost more.

### Model fallback chain

Under Priority, a thread can carry an ordered fallback chain: provider route
(any account, or a native provider the Host serves), model and optional
reasoning effort, across provider kinds (Codex, then Claude, then OpenCode). Edit
it from the **Fallbacks** section of the composer model picker: **Add current
selection**, move rungs up or down, remove them, or switch to **Default** to edit
the chain every thread without its own follows (**Use default** drops a
thread's own chain). A thread with no chain of its own walks its provider
kind's sibling accounts, one rung each. When a chain has routes it replaces the
same-provider fail-over step above: a failure whose kind fails over (connection,
rate limit, exhausted by default) moves the work to the next enabled, healthy
rung after the current one, never one the interrupted work already tried. Sticky
distribution never walks the chain, except for a stalled stream: with **Fall
back on stalled streams** (Settings › AI Accounts › Failure recovery › Edit,
`stalledStreamFallback`, off by default, needs transport fail-over on) a request
that sends no data until its idle timeout (`pi-ai stream idle timeout after …ms`)
moves to the thread's stored chain after its transport retries, under any
distribution. Each retry row of a stalled stream names the route, model and how
long it stayed silent; a turn it stops tells the user to Resume or pick another
model, and how to turn the fallback on.

DSH fixes a step's provider, model and effort before it sends anything, so a
rung cannot take over the failed step. The fail-over selects the fallback for
the Session (the picker names it, and the fallback's own effort replaces the
failed route's), the turn ends with the provider's error and a retry row naming
the fallback, and a follow-up turn starts on the fallback by itself with a
`[ai-accounts fail-over]` message asking the agent to continue where it stopped.
No follow-up starts when you stop the turn, queue a message or pick another
model before it settles. **After a fallback answers** chooses whether the thread
stays there (default; the provider's prompt cache stays warm) or returns to its
selection when the follow-up turn ends; **Return to selection** goes back by
hand. The
chain and the fallback serving each thread live in Host storage. Agents read and
change them through `model_fallback_state`, `set_model_fallback_chain`,
`set_model_fallback_return` and `return_to_selected_model`; other plugins import
the contract from `@dshfiles/ai-accounts/model-fallback-api`. A native provider
has no cooldown signal, so a spent native rung is only skipped for the rest of
the turn that hit it and its follow-up turns.

When a turn stops on an exhausted quota, the Session is listed under **Quota
recovery** in the account's panel. **Resume now** queues a recovery prompt;
**Snooze** (1 h, 4 h, 1 day) pushes it back. If the provider declared a reset
time and the Schedule service is loaded, the prompt is scheduled for that time.
A provider that declares nothing still leaves a workable timer: the retry backs
off 30 s, 1 min, 3 min, 5 min, then every 10 min, and a recovery that ran and hit
the same wall again takes the next rung, so an unannounced reset is picked up
without the user watching the thread. A thread keeps **one** recovery: when
another message hits the same limit before it ran, that failure updates the
pending recovery (account, reset, timer) instead of adding a second one, and a
snooze or automatic-retry choice made on it stays. Any newer user message or
other queued work holds the pending recovery: it disappears from the list and
its timer is removed, so an old continuation never runs over newer work. If
that newer work hits the limit too, the held recovery comes back; once a turn
completes normally it is dropped. **Dismiss** and stopping the Session drop it
for good. A recovery prompt never re-sends the stopped turn's input: it asks the
model to review the request already in the conversation. Records live
in Host storage, so they survive a restart; finished ones are pruned after 30
days, and at most 500 are kept.

The exhausted-limit turn itself carries an inline notice. It shows while
exhausted-limit failover is off, and also when failover is on and the ladder
still stored a recovery for the turn — which happens when no other account
could take the request. It dates the reset and offers **Automatically
resume 1 minute after reset**, which schedules the saved request for one minute
past the reset instead of at the reset instant; when the provider named no reset
the same checkbox offers the backoff above instead. **Resume with another model**
opens the currently available provider/account, model, and reasoning-effort
selects, defaulting to the same model on another provider when one offers it;
**Resume with this selection** applies that route to the Session and then queues
the saved request. The notice re-reads this turn's recovery when it appears, so
a continuations page cached before the failure never hides these controls.

**Why a thread did not resume.** Every failed request on an account route logs
one Host line, `ai-accounts: failed request session=… kind=… decision=…
recovery=…`, and the same fields annotate the `ai-accounts request error` span
(`ai_accounts.failure.*`). `recovery=recorded` means a recovery was stored;
`none:unclassified-failure` means the wording was not recognised as a spent plan
(report the logged `message`), `none:dsh-retried-the-step` that DSH took the step
over, and `none:provider-not-routed-by-ai-accounts` that the model ran on a native
provider. Each stored recovery then logs `ai-accounts: quota recovery
created|reused … autoRetry=… due=… scheduled=…`. The message is redacted:
e-mail addresses, keys, URL paths and long ids are masked, and it is cut at 200
characters.

These lines live only in the Host's memory, so the same decisions also land in a
durable journal that survives a restart: ask the Agent to read
`ai_accounts_failure_log` (read-only; filter with `sessionId`). Each entry is a
`failed-request` (the fields above), a `recovery-recorded` (`created`/`reused`,
`waiting:scheduled`), a `recovery-skipped` (subagent thread, capacity full), a
`recovery-retired` with what retired it (`trigger=inbox:user`,
`pre-step:competing-work`, `dismissed`, `session-stopped`, …; only the message
kind and its framing header, never its text), or a `turn-end-unseen`: a turn
that ended on a quota-like error ai-accounts never saw as a failed request
(`recovery=none:request-error-hook-not-reached`), which also logs a Host
warning. The journal keeps the newest 300 entries for 14 days in the
`dshfiles_ai_accounts_failure_log` storage domain, with the same redaction.
DSH's own `[SCHEDULE CHANGE]` notice, which it injects into a thread whenever a
schedule targeting it is created or deleted (including the recovery's own), is
not newer work and never retires a recovery.

When a turn ends with an authentication failure (including an invalid API key
or a missing credential), an inline **Add or fix credentials** action opens the
AI Accounts panel. Use the account's **Set up key…** action there to store a key
or repair its reference. Other failed turns do not show credential setup.

Every open surface shares one Host reading, cached for 30 seconds; **Refresh**
bypasses the cache.

The Host records one quota snapshot per enabled account on startup and then
at a configurable interval, 5 minutes by default and adjustable from 1 to 60
minutes. Snapshots are kept for 90 days by default, up to 365. A reading in
the same interval updates its row instead of adding one. Failed reads write
nothing, and plugin unload cancels an active collection and closes the
storage domain. History reads return at most 5,000 points, keeping recent
forecast inputs, reset boundaries and banked-reset changes. Values stay in
the Host's local `ai_accounts_usage` storage domain. Credentials and raw
responses are not stored.

The **Usage history** panel shows current limits, quota history split at
reset boundaries, banked-reset changes, and a linear depletion estimate based
on the observed pace. It does not import local token logs from Codex CLI or
OpenCode.

For requests where Fast mode is enabled, AI Accounts records the terminal
Codex Responses event's reported service tier, response status, model, and token
counts. These bounded records use the same retention setting in the separate
`ai_accounts_fastmode` storage domain. Prompts, response text, credential data,
and Session IDs are not stored. The read-only `ai_accounts_fast_mode_history`
tool returns time-bucketed totals for provider-confirmed Fast, default, other,
and unreported tiers. It is a usage signal, not an invoice estimate; calls that
fail before a terminal response event are not counted.
