# @dshfiles/session-controller

![Send the browser only what a thread renders](docs/screenshots/lean-session-follow.png)

![A new turn waits for a free slot under the running-thread limit](docs/screenshots/turn-admission.png)

Owned fork of DSH's native Session controller row (Host commands, `session/follow`, history pages, and the browser
Session client). It keeps the native behaviour and changes what a thread costs to open (see Local delta): on the live
profile one Anthropic thread opened with a 26 MB snapshot, 17 MB of it thinking signatures the browser never reads.

## Host thread placement admission

`sessionsApi.create` accepts an optional `placement` intent. Omitting it, or
passing `{ kind: 'existing' }`, preserves the ordinary cwd/project/preset/model/
title/prompt path and performs **zero VCS discovery**. Plain conversation is
not made dependent on a repository or bookmark.

For `{ kind: 'isolated', base?: string }`, supply `projectId` (not `cwd`). The
Session owner resolves that project's provider through `vcs-provider-port`,
passes its exact workspace id and base, and creates the Session only after the
provider returns `isolated: true`. Missing providers, refused/ambiguous bases
and non-isolating results fail closed with `placement-*` codes and recovery;
they never silently start a Session in the shared checkout. Cancellation is
checked before discovery and after provisioning, before native creation starts.
Cancellation after native create has started can still allow asynchronous preset
resolution to finish and mint a Session; cancellable native creation is a residual
for the next phase, not guaranteed here. A cancelled provider may already have
prepared a workspace; this slice adds no cleanup, retry deduplication or second
metadata owner.

The `thread_create` agent tool exposes the same placement schema and forwards
explicit raw projectId/cwd without legacy normalization or workspace preselection.
The Session owner rejects isolated cwd-only and combined projectId/cwd arguments;
the tool cannot silently upgrade or drop them. Provider refusal codes survive the
Host adapter. Omitted intent keeps its existing selection behavior. The MCP endpoint's `create_thread` publishes
the canonical Session create input and forwards it unchanged.

The published `@dshfiles/session-controller/thread-placement` module owns the
intent/result schemas; it imports no provider implementation. Repository work
stays in the existing VCS adapter. This is a first Host API admission slice of
[Plan A](../../../docs/plugin-independence-audit.md#plan-a--conversation-admission-independent-of-vcs-priority-1),
not a browser first-send fix: composer capture, draft/attachment transfer,
existing UI isolation defaults and backlog/automation entry points are unchanged.
The later browser migration must replace its old delivery path atomically.

## Upstream and license

- Upstream: [`deepseek-ai/deepseek-harness`](https://github.com/deepseek-ai/deepseek-harness)
- Package: `@deepseek-ai/dsh-api-session-controller@0.2.2-rc.2` (MIT, [LICENSE](./LICENSE))
- Pinned revision: tag `dsh-v0.2.2-rc.2`
- Vendored source: [`src/native`](./src/native) is upstream `packages/api/session-controller/src`; [`locale`](./locale)
  is upstream `locale`.
- Typert: `pnpm build` derives [`typert/host.js`](./typert) from the installed stock `lib/typert.host.js`
  ([`scripts/derive-typert.mjs`](./scripts/derive-typert.mjs)), changing the manifest's package name (the Typert loader
  requires it to equal this package's name) and adding the fork's optional list-selector field to both request codecs.

### Why a whole-package fork

`session/follow`, history paging and the browser's opening window live inside this package's Host controller and
Session client; no Slot, service or setting reaches them. This package replaces the `session-controller` Loader row:
its `cordis.patch.yml` disables `session-controller` and inserts `dshfiles-session-controller`. Native rows that
declare `dsh.client.inject` on the stock package keep loading: the browser module table still serves the stock
`/client` module, and `ctx.sessions` comes from this row.

### Thread-local model selection

The published `thread-model-api` dshx module adds `snapshot` and `select` for local model intent. Unlike ordinary native `selectModel`, the guarded selection does not save a global default, enqueue input or wake a stopped Agent. It validates the advertised model and effort, then rechecks queued input and the expected model revision inside native serialized admission before synchronously appending selection plus a supported namespaced plugin-record annotation. Archived and runtime-owned subagent targets are refused, including persisted cold subagents. Reading a cold snapshot does not create an Agent.

The `threadModelPolicy` projection retains explicit provider preference across request headers and replay/fork checkpoints. Only an annotation immediately adjacent to the exact native selection can grant it; ordinary picker/automatic recovery selections clear it. It accepts native model identifiers without imposing a shorter UI limit. The public Agent tools are `thread_local_model_state` and `thread_select_local_model`; Agent callers are self-only, and client/Host callers must explicitly identify the thread. Writes require a user request.

AI Accounts consumes this contract for its sidebar handoff. Its request-policy capture follows native `system-prompt/assemble` timing, and automatic follow/restore writes use commit-time revision checks so a late old request cannot overwrite newer user intent. Live in-flight requests retain their assembled selection; following requests use the new one. The original native picker still persists deployment defaults as before.

The dshx exact Fetch carrier is owner-only in pinned DSH0.2.1-rc.2. Native `remoteAccess.allows` outside a native Remote invocation is not an independent HTTP authorization check; preserve the carrier restriction and Agent self-scope when adding transports.

### Local delta

Every other vendored file is byte-identical to the pinned revision.

| File                                                       | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/native/history.ts`                                    | `entryFor` sends `BrowserEvent.of(event)`: history pages and live follow events reach the browser without per-block provider replay state; `paginate` takes a decoded tail's base seq; holds the cold tail helpers (`tailOpening`, `tailPageOf`, `endsInsideTurn`): a cold `page` or `follow` whose tail lookup finds no stored log (a browser draft never created here) answers `session/not-found` from that lookup instead of repeating it through `observeSession`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `src/native/web/controller.ts`                             | `follow` (moved here upstream in 0.2.2): a cold Session opens from its log tail under the cold-read limiter; an `activate` opening resumes its Agent only when the log stops inside a turn (crash closers), otherwise the first command does; open follows are counted per Session (`isFollowed`), so a followed Session's Agent is never idle-evicted; the opening's records are emptied once the snapshot is delivered; the follow queue carries a 4,096-item / 8 MiB budget                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `src/native/history/listener.ts`                           | `ListenerBuffer` takes an optional budget: each raw value is measured once on arrival and the buffer closes (the client resyncs) past the item or byte cap                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/native/history/controller.ts`                         | `events` (and the deprecated `page`) serves a cold Session's page from the same kept log tail, under the cold-read limiter                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/native/control.ts`, `src/native/client/transport.ts`  | a projection frame's changed values travel on one `session/control` stream as patches from the value that stream sent last per cell: since 0.2.2 a frame lists every change of one event, so a `projection-patch` frame carries the same `changes`, each entry either `{ key, val }` or `{ key, patch }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| [src/native/agent.ts](./src/native/agent.ts)               | keeps the handle of every Agent it creates or resumes (and of fork children, via `own`), and one timer disposes through that handle an Agent idle for 5 minutes: not running (an approval or question waits inside a turn), nothing queued, no open timed question, no history follower, no command holding it, no live child Agent. A resumed cold thread otherwise kept its whole decoded log in the heap forever (90 MB zstd log → +410 MB retained). The Session stays stored and listed, and the next command or follow reopens it cold; a command arriving mid-disposal waits for it, then resumes                                                                                                                                                                                                                                                                                                                                                                                                                        |
| [src/native/index.ts](./src/native/index.ts)               | Starts idle Agent eviction with the history follower count, holds the Agent for `prompt`, `selectModel`, `rename`, `updateQueue`, stopped-turn retry and thread-model selection, and emits no `api-session/removed` for an evicted Session (its `agent/disposed` row already reads cold); registers guarded local model-policy read/select methods and the durable preference projection; `modelCatalog` delegates to the coherent shared catalog below (a page load asked 12 times, up to 2.7 s each); `list` passes the request's projection selector to the row builder; `list`, `follow`, `page`, `prompt`, `cancel`, `updateQueue` and `projections` first offer the request to a registered Session source (see below) and keep their own implementation as the fallback.                                                                                                                                                                                                                                                 |
| [src/native/catalog.ts](./src/native/catalog.ts)           | Owns catalog construction and one `SessionModelCatalog` wrapper; adapter, settings and credential updates synchronously invalidate its single shared build coordinator without eagerly reading partially committed routes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| [src/model-catalog-build.ts](./src/model-catalog-build.ts) | Shares pending builds across TTL intervals, reuses completed snapshots for 5 s while the default and input generation match, and forwards obsolete completions or failures to the latest generation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| [src/native/commands.ts](./src/native/commands.ts)         | Shares supported model validation; local selection rechecks revision, archive/subagent ownership and queued input at the serialized commit, without saving the global default. Ordinary native selection retains its existing default-save behavior. A fork child is recorded with `own` so idle eviction can release it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `src/native/types.ts`                                      | `SessionListRequest.projections` is an optional allowlist: omitted reads every column, `[]` reads none, unknown keys are ignored                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `src/native/client/sessions/notifier.ts`                   | a listener count tells the manager whether a mounted view still renders a Session                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `src/native/client/sessions/projection-store.ts`           | `retainOnly` releases every value outside the keys a list row still reads, preserving subscribed faces                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `src/native/client/sessions/manager.ts`                    | the list pull asks for the eight columns the list surface consumes, falling back to the full request when an older Host rejects the unknown field; history projections stay resident for the last 3 viewed Sessions, and Session instances with no retained scope or view subscription are released past 4 so browsing many threads no longer keeps every event window in the tab; while the summaries are unchanged, a projection frame rebuilds only the rows whose projection values or blank evidence moved, instead of re-merging and re-flattening the whole catalog                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/native/client/sessions/service.ts`                    | `projectList` reuses the published summary of every list entry whose identity and retention are unchanged instead of rebuilding ~3k rows per list change; an unchanged subagent-catalog row is reused before it is rebuilt; a publish that only moves rows' `projectionValues`/`updatedAt` (a streaming turn, ~1/s) waits until 2 s after the previous publish, while added/removed rows, running, blank, title, retention and projection load state publish at once                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `src/tail-log.ts`                                          | new: decodes only the last frames of a cold Session's zstd log and folds the cached projection checkpoint over them (`sessionProjections.restore`); `follow` opens a cold, unforked Session over 1 MB from it and `page` serves its older pages from the same kept tail (3 kept, 2 min, re-validated by file identity); live, forked, torn, migrating or mid-turn logs keep the full read. `paginate` takes the tail's base seq                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/browser-event.ts`                                     | new: drops `replayState.blocks` from `assistant/message` and `assistant/attempt` (message source and stream chunks), keeps `replayState.response` (ids, native stop reason)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `src/native/client/sessions/session.ts`                    | a thread opens with `OPENING_PAGE_OPTIONS` (latest Turn, 20–120 messages) instead of the 50-message, two-Turn, 500-cap window; older pages keep the native window; `retainedOrSubscribed` protects bound scopes as well as view subscriptions; a live Assistant chunk only appends to the event window (it no longer dirties the Session snapshot), and a field-equal rebuild keeps the previous snapshot identity, so `useSession` consumers do not re-render per chunk                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `src/native/list.ts`                                       | cold rows keep their full projection column per Session id until that Session attaches, appends or detaches; every `session/list` used to re-read each cold Session log's compressed prefix (Host gap 70). The optional projection selector is cut from that memoized full block, so a filtered list reads each checkpoint once and never memoizes a partial block. The persisted corpus is patched in place when this Host creates or disposes a Session instead of being re-enumerated. A checkpoint-less cold row's `blank`/`updatedAt` is recovered from its log (opened read-only through `readColdSessionLog`, never `sessionQuery.readSession`, which lists the whole persisted corpus per call) in a background pass whose answers persist in the `session_list_metadata` storage domain ([`list-metadata-store.ts`](./src/native/list-metadata-store.ts)), keyed by `createdAt` and the log's persistence revision: a later start re-folds only a changed small log and never re-stats one already past the draft size |
| `src/native/corpus-signature.ts`                           | new: the cheap change signal `list.ts` probes at most once a second while it serves the cached corpus: project directory modification times under the JSONL store root and the Session ids of a moved project, so a Session another process stored is listed without re-reading every header                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `src/native/client/index.ts`                               | typing only: no duplicate `Context.sessions` augmentation (the stock one reaches every dshx client program), and the connection cast goes through `unknown` (dshx types see Host types)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `src/host.ts`, `src/client-entry.tsx`                      | new: dshx entries calling the native plugin                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `src/mime-types.d.ts`                                      | new: the one `mime-types` call's type; upstream gets it from its workspace                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

`interruption-api` serves availability and resume for Chat's latest interrupted
turn (a Host exit, or a model request that failed after its retries; not a user
stop or a signed-out account), including the `chat_resume_interrupted` agent tool.
A stopped turn that recorded no assistant message or tool call (its only request
failed, signed-out accounts included) is offered as `retry` instead:
`retryStoppedTurn` wakes it with a `turn-retry` notice (`src/turn-retry.ts`)
rather than a human "continue" prompt, through `chat_retry_failed_turn`. Prompt admission checks
the expected ending sequence, idle status, and empty inbox after asynchronous
attachment validation, immediately before delivery. Intervening work invalidates
the action; a deterministic request id makes retries idempotent. A message that
arrived after the interruption but never started a turn does not invalidate it:
a restart can persist the message and leave no turn to run it, so the stopped
task still offers Resume.

### Driving threads: `sessions-api`

The published `sessions-api` dshx module (`sessionsApi`, owner `@dshfiles/session-controller`) is the typed way for
another plugin (`createHostApiClient`) or a browser (`useApi`) to drive a thread. Every method runs the same native
path as the Chat UI; native refusals keep their message with a `session-*` code.

```ts
const sessions = createHostApiClient(ctx, sessionsApi, '@acme/plugin')
const { sessionId } = await sessions.create({ projectId, title: 'Nightly triage', model: { provider, model }, prompt: 'Triage the new issues.' })
await sessions.setInstruction({ sessionId, key: '@acme/plugin:tone', text: 'Answer in French.' }) // text: null removes it
await sessions.message({ sessionId, text: 'CI finished: 2 failures.', wake: true })
await sessions.wait({ sessionId, timeoutMs: 120_000 }) // { status: 'idle' | 'running' }
await sessions.compact({ sessionId }) // or command({ sessionId, line: '/goal …' })
const { value } = await sessions.generate({ prompt, jsonSchema: { type: 'object', properties: { title: { type: 'string' } } } })
```

| Method                           | What                                                                                                                                                                              |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list`                           | visible threads newest first (title, directory, project, running), filtered by `query` or `projectId`; blank and subagent threads are left out                                    |
| `messages`                       | a thread's last user and assistant messages, oldest first, each clipped to 8,000 characters (live or cold thread)                                                                 |
| `create`                         | thread in a project or directory, with optional agent preset, title, model and first prompt                                                                                       |
| `prompt`                         | user prompt, `queue` (default) or `steer`                                                                                                                                         |
| `command`                        | one slash command line, as typed in the composer                                                                                                                                  |
| `message`                        | a message recorded with the calling plugin as its source (`dshfiles-plugin-message`); `next-turn` or `next-step`, `wake` to start an idle thread                                  |
| `compact`, `interrupt`           | `/compact`; stop the running turn, keeping the queue. `compact` holds a cold thread's Agent for the whole command and, with `minTokens`, answers `skipped` below that prompt size |
| `wait`                           | until idle with nothing queued, or `timeoutMs`                                                                                                                                    |
| `selectModel`, `selectAgent`     | the thread's model; its agent preset                                                                                                                                              |
| `instructions`, `setInstruction` | keyed instructions every later request carries in its system prompt (a section, so a removed one leaves no trace in history), kept in dshx plugin storage                         |
| `generate`                       | dshx `generate` for Clients: one model call outside any thread, `jsonSchema` for JSON output                                                                                      |

None of these is an agent tool: what the agent may do to other threads is thread-sidebar's thread tools, which now
call this API for create, prompt, stop and model selection.

### Running-thread limit

Fan-outs, routines and webhooks can start many turns on one Host at once. **Settings › General › Running threads
limit** caps how many threads run a turn at the same time; `0`, the default, keeps the native behaviour (no limit).
**Subagents take a slot** (off by default) decides whether running subagent sessions count; subagents themselves are
never held, since delegation starts them.

Once the cap is reached, a new turn for an idle thread is accepted but parked in that thread's inbox
(`agent.send(…, 'next-turn', false)`), so it is durable and visible in the native queue. Its composer shows
**Waits to start · N ahead · R of L running** with **Start now**, which starts it past the limit; when that
fails, the button reads **Try again** and the notice links to Settings › General, where the limit lives. Waiting
turns start first in, first out whenever an Agent goes idle or leaves, or when the limit is raised or set to 0. A
follow-up to a thread that is already running is never held: the native queue runs it after the current turn.

The limit is stored in this plugin's storage (`turn-admission/policy`) and applies live, without a restart. The
queue order is in memory: after a Host restart, parked turns stay queued in their threads until resumed or prompted
again. The `session-turn-admission` API (dshx module `@dshfiles/session-controller/turn-admission-api`) backs the UI
and the Agent tools `thread_admission_status` (read), `thread_admission_configure` and `thread_admission_force_start`
(only when the user asked). The Settings row and the waiting notice are rendered by `@dshfiles/chat`, which already
depends on this package; both hide while the API is absent.

### Live model catalog

The Host cache listens to the same inputs as the native model picker: `llm/adapters-updated`,
`settings/document-updated`, `credentials/record-updated` and `credentials/reference-updated`.
Invalidation is lazy. A credential/settings notification may precede publication of an account route;
the later adapter commit invalidates any intervening read again. The single coordinator shares pending builds
even across TTL intervals and reuses completed snapshots for five seconds after completion. A read or failure
from an obsolete input/default generation forwards to the latest build, so already-waiting readers cannot
receive a pre-commit catalog. This preserves coalescing without hiding a newly connected, renamed or removed
provider until a reload.

[Catalog regressions](./tests/host/model-catalog-cache.test.ts) use the installed `LlmRuntime` and real adapter
registration/replacement, including same-id catalog changes and a stale in-flight read settling after commit.
Run `./node_modules/.bin/vitest run tests/host/model-catalog-cache.test.ts` from this package.

### Local unsent drafts

The public `@dshfiles/session-controller/draft-client` dshx module owns `ctx.sessionDrafts`:

- `list`: observable identity/workspace/preview metadata plus `local`, staged `model` and `agentPreset`;
  empty local blanks have `preview: ''`.
- `create({ workspaceId, cwd, agentPreset? })`: allocates a fresh retainable local identity, with no Host call.
- `update(id, { text, hasAttachments })`: stores bounded preview metadata before the first nonempty update
  materializes the Host Session. The composer alone owns full text and attachments in its existing conversation store.
- `stageModel(id, selection)` / `stagePreset(id, preset)`: consume local choices without a Host RPC;
  return false for an already-materialized Session so controls retain their native mutation path. Empty choices
  stay in memory only. The latest choices drain after creation and before history, warmup or first-send readiness.
- `whenCreated(id, signal?)`: waits without activating an empty blank; abort cancels only this waiter.
- `retry(id)`: retries failed materialization; sending again also retries. Failure keeps the identity, metadata,
  and composer buffer, and appears in the Session error snapshot.

Only typed/attachment draft metadata is persisted (`dsh.sessionDrafts`). It survives creation failure and reload;
Host-derived nonblank evidence retires it, independently of the hero's existing `blank` presentation.
Writes re-read browser storage, merge only changed identities, and remove only explicitly cleared/retired identities,
so independent tabs do not replace each other's draft lists. Rejected writes preserve the in-memory draft and pending
metadata changes and show a Session warning; a later edit retries the write.
Local history/follow, projections and Session mutation methods never address an uncreated identity.
A local `mainView`/`sidebarView` reference is synchronously binding-ready; its Session stays `cold` until
materialization enables background history. Other operation references keep real-history readiness.
`using()` waits for local creation before acquiring a reference, so speculative command-catalog warmup cannot
keep an abandoned empty view alive; caller cancellation and Controller disposal cancel that unretained wait.
`ctx.sessions.create` and `createOptimistic` retain their native real-creation semantics for agent and JJ flows.

Before retrying a submitted draft, the composer re-admits its captured outgoing text/attachment presence through
`update`. Attachment-only sends and asynchronous reference serialization can clear the editor before the sink runs;
using the now-empty editor snapshot would prevent retry. This admission updates bounded discovery metadata, not the
editor or another text buffer. Regression tests cover real composer clear ordering and owner recovery without
creating a second Host identity after a selection failure.

The cohesive project-header and typed-draft lifecycle was accepted in [upstream PR #1](https://github.com/astahmer/dshfiles/pull/1).
Both native model/preset companions are required alongside the updated controller, navigation, composer and sidebar;
profile activation is a coordinated, user-controlled restart rather than an arbitrary mix of old/new clients.

### Session sources (remote Sessions)

`src/mirrored-sessions.ts` (new, not vendored) lets another plugin register Sessions this Host does not own — today
`@dshfiles/multi-host` registers the Sessions of every reachable remote runtime. The contract is
[`@dshfiles/session-source-port`](../session-source-port): one source mirrors the `session/*` endpoints it implements,
so `session/list` merges its rows into this Host's list, and `follow`, `page`, `prompt`, `cancel`, `updateQueue` and
`projections` forward the caller's request unchanged to the runtime that owns the Session. A Session this Host has
attached, listed or stored always stays local (a stored one is found through this Host's persistence before any source
is asked, so the first open after a restart never waits on a remote runtime's ownership check), a source that cannot
answer falls back to the local implementation, and one unreachable runtime never hides this Host's own threads. Newly listed rows are published as `api-session/added` (and a changed
running state as `api-session/status`), so an open browser adds the thread without waiting for its next pull.

### Build

`tsconfig.host.json` compiles the Host side with tsc into `build/host` first: the dshx bundler keeps TC39 `@Remote`
decorators as written, and Node rejects them; upstream's build compiles with tsc too. `dshx build` then bundles
`build/host/host.js`. The client inlines what the native client chunk inlines and loads `@deepseek-ai/cordis`,
`@deepseek-ai/dsh-api-gateway/client` and `@deepseek-ai/dsh-client-store` from the module table, as the native build
does. `pnpm typecheck` runs the client program and the Host program with its tests (`tests/host`).

`src/host.ts` is the fork's entry shim and must import the vendored native entry `src/native/index.ts`, so the lint and
format configs exclude it with `src/native/**`.

### Updating upstream

1. `node scripts/native-fork-diff.mjs session-controller --to <new-tag>` lists what upstream changed between the pinned tag and
   the new one, and which of those files carry a local delta.
2. Copy the new `src` over `src/native`, re-apply the delta table, and bump the pinned version here and in
   [docs/native-forks.md](../../../docs/native-forks.md).
3. `pnpm build && pnpm typecheck && pnpm test`, then `node scripts/check-browser.mjs boot session-controller` and the
   composer and sidebar journeys.
