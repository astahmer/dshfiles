# Thread workspaces (jj-integration)

![Pick a New-thread project](docs/screenshots/new-thread-project-picker.png)

![Workspaces page](docs/screenshots/thread-workspaces-panel.png)

![New thread destination and workspace isolation](docs/screenshots/thread-destination.png)

![Start a thread workspace from a remote bookmark](docs/screenshots/thread-destination-remote.png)

![Choose a conflicted bookmark's revision](docs/screenshots/thread-destination-conflict.png)

![Land from the end of a turn](docs/screenshots/turn-end-integrate.png)

![Choose a project's main branch](docs/screenshots/project-main-branch.png)

Lets many agents work on one jj repository at once: a thread can run in its own
jj workspace beside the repository, and **Integrate** moves its finished work
into the project's [main branch](#main-branch-per-project) (`main` unless the
project names another). The integration page lets each ready workspace choose
another local bookmark before integrating. Internally, jj rebases the thread
revisions onto that bookmark's current tip, then advances it; existing ancestry
stays intact.
Git-only repositories (no `.jj`) get the same flows through a git backend; see
[Git repositories](#git-repositories). jj stays preferred wherever `.jj` exists.
Works on stock DSH 0.2.0-rc.2; no core patch. Needs **jj 0.46 or newer**: reporting a workspace whose folder was deleted relies on
`jj workspace list` still naming that workspace's recorded root, which 0.45 reports as `null`.

Open the reusable **Land** view from navigation or the Workbench chooser.

## Starting a thread

A blank thread shows a destination bar above its composer:

- **Host**: `Local`, or a machine registered with
  [`@dshfiles/multi-host`](../multi-host/README.md) (status dot, **Add host…**,
  **Manage hosts…**). With a remote host chosen, the folder, bookmark and
  workspace chips describe that host (through its own jj-integration), and the
  composer starts the thread there; see the multi-host README.
- **Folder**: a registered project, **No folder** (a scratch directory,
  `~/.dsh/no-folder`), or **Open folder…**.
- **Bookmark** (jj repositories): the bookmark the thread starts from. With
  default isolation enabled, this is the project's [main branch](#main-branch-per-project),
  independently of the project checkout's current bookmark. Picking another
  starts the thread in its own workspace at that bookmark. Existing isolated
  destinations keep their selected bookmark; with isolation off the chip describes
  the shared checkout instead.
- **Start from remote**: the same menu lists fetched remote bookmarks
  (`main@origin`; `origin/main` in a git repository), the main branch first.
  Picking one fetches only that bookmark (45 s timeout), then starts the thread
  workspace there, so it begins from what the remote holds now. Offline, it
  starts from the last fetched position and the Host logs a warning. Local
  bookmarks and branches never move.
- **workspace** toggle: run the thread in its own jj workspace,
  `<repository>-threads/thread-<id>`, created with `jj workspace add -r <bookmark>`.
  The bookmark must name one revision: an unknown name, an ambiguous prefix or a
  conflicted bookmark is refused before anything is created, so a retry cannot
  leave a second workspace.
- **Choose <bookmark>'s revision…**: shown beside a conflicted bookmark's
  refusal. It lists the revisions the bookmark points at, with nothing
  preselected; **Point <bookmark> at <revision>** runs
  `jj bookmark set <bookmark> -r <revision>` only after that click, then the
  refused move runs again. The Host first checks that the bookmark is still
  conflicted and still holds that revision. The other revisions stay in the
  repository. Before any later operation, `jj undo` in the project brings the
  conflict back. The UI automatically retries the refused move, so after that
  retry inspect `jj op log` and use `jj op revert <bookmark-set-operation-id>`
  for the explicit bookmark change; do not blindly undo the latest workspace
  operation or restore the whole repository state. The agent has
  the same pair: `jj_bookmark_conflict` (read-only) and
  `jj_resolve_bookmark_conflict` (`confirm: true`, only when the user chose).

A Session's directory is fixed once created, so each change opens a blank
thread at the new destination. Leaving an unused thread workspace keeps it as
the project's spare for that bookmark, so toggling back reuses it and its blank
Session.

**Two threads never share a thread workspace.** Three guards hold this, whatever
the toggle remembers:

- A blank Session that sends from a thread workspace another Session uses moves
  to a fresh one first, even with isolation off. This also covers the blank
  source Session a first send leaves behind (the send moves only the draft), so
  reopening and sending from it isolates again.
- `thread_create` (and every caller of the `ownWorkspaceFor` API) pointed at an
  occupied thread workspace starts in a new one branched from that workspace's
  latest revision: its working copy when it holds work, else its parent.
- A thread started from a backlog item always takes the `provision` path with
  `isolate: true`, whatever `isolateByDefault` says: backlog work is
  independent, so `@dshfiles/backlog` never starts it in a checkout another
  thread is editing. Outside a jj repository `provision` answers the project
  workspace unchanged, and a Host without this plugin leaves backlog on its own
  fallback.
- The Host never reuses a requested workspace name that a folder or jj workspace
  already holds; it silently picks another.

**A New thread claims nothing on arrival and prepares its destination while the
draft is written.** The sidebar button, the palette and the project picker open
the composer at once in the project (or current) checkout, and with
`isolateByDefault` on the blank thread stays there: the destination bar shows the
workspace it will take (the spare when there is one, else a workspace named by
the client) without creating it. As soon as the draft holds something, that
destination is prepared in the background: the jj workspace is created or claimed,
its blank Session is connected without changing the main view, and the prepared
state is kept as this project's spare so the next New thread reuses it.
The first Send then copies the draft, attachments and structured references into
that Session and submits, instead of waiting for provisioning and a Session; when
the preparation is still running, the send waits for the same work rather than
starting it twice. The view follows the created thread only while this New thread
screen is still the one on screen (its own blank Session, no main panel, not the
Start page); after another thread or tab the thread is offered in a toast instead.
When it follows, the main-tabs strip replaces the source blank Session tab with the
isolated Session tab, so the submitted conversation stays in the tab the user sent from.
Each first send runs on its own, so opening another New thread right after Send,
or sending two threads back to back, keeps every prompt in its own workspace.
Typing never waits on jj, and a New thread whose draft never sends leaves one
reusable spare rather than a pile of workspaces. With isolation off, a thread that started in another thread's workspace
returns to the project checkout on arrival, which creates nothing. The chip
reads "Preparing own workspace…" with a spinner while the first-send switch runs.
A thread workspace is a detail of its thread (b:212a): the project chip, the run
summary, the thread header ("Own workspace", "In the project") and the Inbox name
the project and the thread, never the `thread-xxxxxx` folder, which stays in
tooltips, the details' mono path and the row's Copy path item. Each
new thread is moved at most once, so a manual toggle sticks, and a blank thread
already alone in a thread workspace is already at its destination: a page
reload, or the fresh Session DSH opens in the workspace a switch moved it to,
keeps that workspace instead of provisioning another. The thread sidebar shows a
thread workspace's sessions under its project.

Creating a thread workspace never runs dependency setup; any previously saved
`setupCommand` is ignored. After the thread starts, check the project's single
`jj workspace preparation` memory note,
verify its command against current project instructions, and prepare only when
its explicit conditions match; no note or unmet conditions means no setup. This
keeps workspace allocation fast for docs-only and other non-code work.

## The thread workspace control

One control in the conversation header carries the workspace state:

- It names the thread workspace (`thread-<id>`) with a badge for the revisions
  waiting to rebase, or the shared project checkout when the thread runs beside
  the other threads. It never disappears while the state loads, so the header
  cannot lose the only way to the thread's workspace actions.
- While the workspace holds described, conflict-free work and no thread in it
  is busy, the header shows one primary **Land** button beside the control. It
  opens a confirmation that lists the revisions before anything moves; the
  menu's **Land on main** opens the same confirmation. With nothing to land, or
  while landing cannot start, there is no button and the menu says why.
- Its menu shows the workspace path, what the workspace state is (ready to
  integrate, up to date, behind `main`, conflicted, shared checkout, or blocked),
  **Integrate into the configured bookmark** (main by default), **Open thread workspaces in side panel**, and
  **Download session log**.
- While a session is running or a question waits, **Integrate** becomes
  **Queue integration into `main`**: the Host keeps the request and runs the
  regular guarded integration as soon as every Session working in that jj
  workspace is idle (woken by Session events, with a 30 s fallback). The menu
  then says it is queued, the
  trigger shows a clock, and **Undo** cancels it until the rebase actually
  starts. Queueing and cancelling also leave dated inline chat notices; the
  active queue notice has its own **Undo** action. The thread list shows a subtle
  **Integration queued** tag until cancellation or completion. Repeated queue
  requests add no duplicate notice; a rejected cancellation adds none either.
  The queue and its latest 1,000 notice events live in Host memory, so a Host
  restart drops them. Reloading the browser keeps them. Notices during a running
  turn require the owned `@dshfiles/chat` renderer; stock chat renders turn-tail
  contributions only once the turn ends. The sidebar tag works with either.

### Integrate from the end of a turn

The newest completed turn carries the configured integration target one click away: when the
turn ends and the thread workspace is ready (described, conflict-free revisions,
no Session writing, no question waiting), an inline row beside the answer names
the pending revisions and offers **Integrate into the configured bookmark**. It runs the header
control's own land action; the header stays the permanent entry point, and the
row disappears as soon as the work lands. The count toggles open the exact
revisions that click will land — change id, description and any conflict — so
landing is never blind; a long list scrolls inside the row instead of growing
the transcript entry.

- Only the newest turn offers it: older turns keep their dated notices, so a
  long thread never grows a column of stale buttons.
- It is hidden for a shared checkout, an archived thread, a queued or running
  integration, unverified activity, and any workspace the control center
  classifies as blocked — undescribed, conflicted or missing. It never offers
  work the Host would refuse.
- It rides the stock `conversation.chat.turnTail` slot, which renders once the
  turn closes: the offer appears exactly when the thread stops working.

### Session-log export

DSH's `@deepseek-ai/dsh-session-log-export` (MIT, `0.2.0-rc.2`, upstream
`packages/session-query/session-log-export`) draws its trigger and its progress
modal inside one header cell, so a plugin cannot move the trigger without the
modal. The slot ledger shadows a cell by priority, so this plugin registers the
same `session-log-download` cell at `priority: -1`: its own row in the workspace
menu is the only trigger, and the cell it shadows keeps reporting through the
plugin's controller service (`ctx.sessionLogDownload`) as a toast instead of the
modal.

- The row appears only while that service exists, so a profile without the
  export plugin keeps its own header and simply has no export row.
- Both entry points report: the menu row and the `/export` composer command run
  the same controller, and the shadowed cell turns each finished export
  (success or error) into one toast.
- Re-read the cell's contract when the pinned DSH version changes: if upstream
  splits the trigger from its feedback, drop the shadow and the port.
- The remaining gap (no way to keep a native modal while moving its trigger) is
  recorded in [`plans/dsh-host-gaps.md`](../../../plans/dsh-host-gaps.md).

## Finding a thread workspace

The **Thread integration** page is available from the left panel and as a tab in
the conversation's right side panel, beside Jujutsu and other tools. The main tab
dragged onto the open side panel moves there through the cancelable
`dshfiles:move-panel-aside` request this entry answers; the side tab's menu row
_Move to main area_ reverses it. It is the
integration control center: each ready workspace row has a bookmark combobox
(defaulting to the configured bookmark, `main` by default) for its individual
Integrate action. The banner's **Integrate all (n)** action uses the configured
bookmark. The page also has a tab per integration state with live counts, a
separate lifecycle filter, and compact rows grouped into
**Conflicts**, **Ready to integrate**, **Stale**, **Blocked**, **Integrating** and
**No changes or already integrated**. Empty groups are not rendered at all; their
counts stay in the filter bar.

Integration state and lifecycle are deliberately separate. Integration state is
`ready` (described, conflict-free pending revisions and no writing session),
`stale` (the bookmark moved past that work and no revision was authored for
`staleAfterDays`, so it is listed on its own tab and left out of Ready and the
inbox, while its row still lands one workspace at a time), `blocked` (pending
revisions plus one specific unmet prerequisite), `conflicts`, `integrating`,
`integrated`, `no changes` or `unverified` (the workspace directory is gone, or
the Host could not verify its sessions). Lifecycle is active, waiting for input,
idle, finished or missing, and the **Lifecycle** filter narrows rows by it
without changing the integration classification.

A workspace that merely sits behind the bookmark has no work to offer: it is
**No changes** with an advisory "base is N behind main" note, never a blocker.
"Behind" counts the commits the bookmark has that the workspace lacks, so a
thread's own pending revisions are never counted as being behind. The default
**Needs attention** view hides completed rows; **All** and a lifecycle filter
reach everything.

Each row is its thread: the conversation title first, else the pending
revision's description, else "Untitled thread", with the project and lifecycle as
secondary metadata. The workspace folder is in that line's tooltip, the expanded
details and the ⋯ menu's Copy path, never a label. It shows when it was last active, how many user
messages the thread holds, how many revisions are pending, how far its base sits
behind the bookmark, its status chip and the primary blocker. A blank New-thread
slot the app left in the workspace is not a conversation: it never names the
row, dates it, or counts as its history, and it does not keep an archived thread
from reading as archived. A registration with no conversation and nothing
pending is not a row at all. The message count is this plugin's
`promptedTurnCount` projection (turns a human prompt opened, counted as
`turnOutline` marks them), listed by the Session list in place of the whole
outline, so it costs no log read, no conversation opening and one number per
thread instead of every turn's previews. A thread whose checkpoint predates the
projection shows no count until its Session is opened or runs again. Clicking anywhere in the row expands it (or
use the chevron); the details list every blocker, the pending revisions, the
thread's sessions, the workspace path with a copy
action, and **Preview**, which loads the latest three user/assistant text
messages on demand. Hover the current thread workspace chip in the conversation
header to load a compact revision graph for the thread, configured bookmark and
origin ref, and default workspace.

Only rows that are ready carry a checkbox; the banner then offers **Integrate
selected (n)**, and the queue runs those workspaces one after another through the
same coordinator, reporting queued, validating and rebasing phases as they
happen. A queue line names what is active, queued or failed. Behind-only work and
revisions already integrated are never offered again, and a failed row keeps its
**Retry** action.

## Main branch per project

Every project has one main branch: the bookmark (git: branch) its thread
workspaces start from, **Integrate** advances, and the Jujutsu panel, Changes
and pull requests compare against. The first of these decides it:

1. The choice in **Settings › Projects › Main branch** (`repositoryBookmarks`),
   kept in your profile, never in the repository.
2. `bookmark` in the repository's `dsh.project.json`.
3. Origin's default branch, when a local branch of that name exists: git's
   `origin/HEAD`, or the `trunk()` alias `jj git clone` records (read only from a
   jj repository with an `origin` remote, cached for two minutes).
4. The global `bookmark` setting (`main`).

`jj_project_bookmark` (API `projectBookmark`) reports the result and the layer
that chose it; `jj_set_project_bookmark` (API `setProjectBookmark`) makes or
removes (`bookmark: null`) the Settings › Projects choice. The Host writes it
against the settings revision it read and retries a conflict, so two windows or
an agent saving at once keep both projects' choices. Other plugins read it through the `@dshfiles/jj-integration/project-bookmark`
client module: Jujutsu names its main landmarks, chat reference previews, trunk
lane and **Rebase onto** item after it, and its composer bar's default
**Main branch** base compares against it; pulls-review (panel, `/pulls` and
`pulls_review`) starts a review without a base from it; pull-requests targets it
when it is chosen or declared (otherwise the GitHub default branch); backlog's
`Closes b:…` and revision gates count what reached it.

Changing the choice drops the Host's cached repository and thread views at once,
and Settings tells every open Jujutsu and Changes view to read the branch again.

## Integrating into main

**Integrate** (the thread workspace control or panel) runs in the thread's own
workspace, serialized per repository. It rebases the thread's described
revisions onto current `main`, then advances `main` to the resulting tip; it
never rebases existing `main` ancestors or pushes. `/rebase` and the
`jj_thread_rebase` tool remain compatible names for the same operation. They
refuse from any workspace that is not a managed thread workspace (including a
shared checkout), where there is no safe per-thread target. Integration is
available only after every Session in the thread has stopped running and no
question is waiting for an answer, except the calling agent's own session (see
the hand-back note below):

1. Abandon empty leftovers between `main` and `@`.
2. Refuse revisions described as nothing or `wip`.
3. `jj rebase -b @ -d main`; on conflict, report the files and leave `main`
   where it was.
4. `jj bookmark set main -r <tip>` (forward only; retried after a rebase if
   another writer moved `main`), then `jj new main` when `@` held work.

5. When `syncWorkspaceAfterLand` names a workspace (`default`, the checkout
   `dsh web` usually runs from), run `dshx checkout sync` for it in the
   background with the exact landed commit (`--revision <commit-id>`); it keeps
   local edits and refuses if that commit is no longer on the bookmark. This
   avoids silently syncing a later bookmark tip. dshx and changed plugins are
   rebuilt. The panel shows the outcome, e.g.
   `default updated · 3 plugins rebuilt · restart to apply`, with **Restart**
   (the thread sidebar's restart) when a Host bundle changed; client-only
   changes arrive over HMR. A conflict or a build failure is reported as
   `not updated` (destructive styling, Activity type `workspace.sync_failed`).
   A refusal, such as described work the bookmark lacks or another workspace
   built on the checkout, is a safe no-change outcome. The checkout is
   `kept as is`, its local work is preserved, and the line names the next safe
   step from dshx's hint (default styling, Activity type
   `workspace.sync_refused`).

When Rebase stops on conflicts or descriptions, it queues a message asking the
thread's agent to fix them and rebase again with `/rebase` or the
`jj_thread_rebase` tool (`askAgentToFixLanding`). Nothing is pushed. That
handed-back agent is the one session exempt from the idle check above: it cannot
resolve conflicts and then rebase while its own turn still counts as running.
Every other session of the thread must be idle, and the UI paths keep the caller
in scope, so Rebase stays refused while a user's session works.

A jj thread workspace is one folder, and more than one DSH thread can end up
working in it (a thread started from inside another one, a fork). The idle check
therefore covers every Session with that folder as its working directory, not
just the conversation you are looking at. A refusal names the Sessions actually
keeping it busy, with their titles, so "this thread is idle" never disagrees
with the message: another thread in the same workspace is what blocks it. The
queued integration drains once those Sessions fall idle too.

That idle check reads the Host's Session list, which folds every stored
Session's projections and can take longer than one budget on a large store or a
busy Host (~18 s cold on a store with a thousand Sessions). It reads with a 15 s
budget per attempt and keeps waiting on the same read for up to three attempts
instead of restarting it, so a fold that was nearly done still answers and the
rebase proceeds; only a read that stays unreadable for 45 s refuses with "refresh
and retry", and by then its work has warmed the next attempt.

Each successful rebase adds a one-line row to the conversation, after the turn it
followed: "Landed on main" and how long ago, with the 8-character tip change ID and
the exact time in its tooltip; a thread that keeps working and lands again gets
one row per land. A clean land shows no toast: the header's "✓ Landed" (which
fades in over the count) and this row confirm it, and the confirmation dialog
hands focus back to the Land that opened it, or to the composer once it landed.
Only a land that stopped or left a warning reports in a toast, which counts the
revisions instead of naming their ids. While the header shows Land, the turn-end
offer keeps its sentence and revision list but not a second Land button. The latest row's actions are
what `integratedThreadActions` selects: **Settle** alone by default, **Archive**,
both, or none. Archive acts on that Session only; Settle asks
`@dshfiles/thread-sidebar`, which owns the settled status, through the cancelable
`dshfiles:thread-settle` window event (`src/settle-request.ts`), so the status has
one writer. Both are disabled while the Session is running. Automatic settling
and archiving are not a second policy here: "Settle integrated threads" and
"Archive settled threads" in Settings › Thread sidebar already do it on a delay.

### Fresh Land state

A land answers only once the landed thread's entry in the cached inventory has been
read again (`RepositoryViews.replaceThread`) and its Ready item retracted, so the
thread list's refetch on `dshfiles:jj-changed` stops showing "1 to land" and its
Land at once instead of after the rescan (5.5 s measured before). New work shows
Land without the one-minute idle poll: the Host watches the operation heads
(`.jj/repo/op_heads/heads`) of every repository the last scan named
(`src/repository-watch.ts`, no jj process) and publishes `repositoryChanged` with
that repository's thread workspaces, at most once a second; each open header,
turn-end offer and marker of one of those threads reads its status again. A
git-only repository, or a Host from before the event, keeps the polls. The watch
is Host code: it takes effect after a DSH restart.

### In the Inbox

A conflicted workspace, or one whose queued land stopped, is a Failed Inbox item with Retry. A workspace with
described work to land is one Ready item keyed by the workspace (`src/attention-provider.ts`): the headline names the
thread (“Add login page” is ready to land.), the detail says what landing brings (`3 files, +120 −14 · feat: add
login · 2 more revisions`, from `jj diff --stat` through the cached view reads). The item is updated in place and
never re-fires: it stays as it is while the thread is busy, asking, describing or queued, resolves only when nothing
is left to land, the workspace is gone or Land is blocked, and a new diff stat never reopens an item the user marked
Done. In the Inbox, **Land** first shows what will land and asks to confirm, then runs the same guarded land as the
Land view; **Review** opens the thread's Changes view. Agents land with `jj_thread_rebase`.

### Verified automatic integration

`autoIntegrationScope` defaults to `none`, so the manual dashboard and `/rebase`
remain the only integration paths unless automatic integration is enabled. With
`isolated`, a completed turn can integrate only when its Project Checks pass and
the thread workspace has exactly one owning Session. Scope `all` also makes
isolation the default for new threads; existing shared workspaces remain manual.
The composer workspace control can still opt a new thread out of isolation.

A repository can opt out of automatic integration entirely with the **Auto**
switch beside its project header in **Thread integration**, or by adding its
absolute path to `autoIntegrationExcludedRepositories`. Use it for a checkout
whose bookmark only accepts pull requests, such as a protected `main` on a team
repository: automatic integration never moves that bookmark, while a manual
**Integrate** on a row still does.

Automatic integration is separate from **Integrate**: it checks the completion
receipt against the source revision, pins the current bookmark, and fails closed
on detached work, represented or mixed patches, or scans that cannot prove patch
equivalence. It rebases the thread, reruns Project Checks against the exact
rebased working-copy revision, then advances the bookmark only if the checked
candidate and target are still current. Stale work, conflicts, and failed checks
stop before the bookmark moves. A cancellation received before the move also
stops it; if cancellation races a completed move, the confirmed landing is
reported instead of a false cancellation. The thread agent receives a repair
message when it can safely continue. After a successful automatic landing,
`syncWorkspaceAfterLand` applies to the DSH checkout just as it does after manual
integration.

## Cleanup

Every 10 minutes, a thread workspace whose threads are all archived and that
holds no revisions to rebase is removed: `jj workspace forget`, its own empty
revisions abandoned (no stray heads), its directory deleted, its registry entry
dropped. The conversation sessions stay in DSH and remain archived. A workspace
with revisions to rebase is never removed automatically; its row's More menu
offers **Remove workspace and work to rebase…** behind a confirmation that names
how many revisions will be abandoned.

The same sweep clears the `node_modules` of an archived thread kept for its
unlanded work with the project's cleanup script. When either removal fails, the
activity timeline records `workspace.cleanup-failed` (attention) on the owning
project's path, with the reason and the next step: remove the workspace from its
row once the cause is fixed, or rerun the cleanup script with the exact command
it names. Each sweep retries, so a failure is reported once per workspace and
reason, and again only after a success or a new reason.

Manual removal forgets the jj workspace, removes its DSH workspace registration,
and permanently deletes its folder. It does **not** archive or delete the
conversation sessions; they remain in DSH with their original archive state.
The confirmation dialog explains these effects before removal.

### Clean up idle workspaces in one pass

The Jujutsu panel's repository menu (⋮) offers **Clean up thread workspaces…**.
Pick how long a workspace must have been unused (1h, 6h or 24h) and which kinds
to remove: **Empty** (never landed anything) and/or **Already integrated**
(landed, nothing left above the bookmark, or all of its work is already on
another bookmark). **Stale work** is a separate opt-in group: pending work Land
calls Stale, i.e. the bookmark moved past it and nobody changed it for
`staleAfterDays` (7). Selecting it abandons those unlanded revisions, so it is
never selected by default and the preview names each row before anything is
removed. The dialog previews the list before
anything is removed. One confirmation then discards every match exactly as the
row's own Remove does: never forced, except the Stale rows you selected, whose
unlanded revisions are abandoned. It also abandons the empty, undescribed
revisions nothing builds on: no working copy, bookmark, tag or revision with
content or a description descends from them, so no live workspace is rewritten.

The confirmation starts a **background job** and closes at once. Removing a
workspace deletes its `node_modules`, so the pass can run for minutes; it
continues on the Host whether or not the panel stays open. A trail line under
the panel header polls the job (scanning, then `3/8` while removing workspaces
and untracked folders, then abandoning empty revisions) and keeps the last
result on screen — `6 thread workspaces removed · 2 kept` — until dismissed.
The same job is readable and replayed from the activity timeline, and a second
click on the same scope attaches to the job already running instead of queuing
it twice. A Host restart drops the trail with the job; what it had already
removed stays removed.

Every job records the repository that owns the folder it was asked from
(`repoRoot`), so a cleanup started from an isolated thread workspace, which
sits in the sibling `-threads` directory, belongs to its project. The owner
comes from the cached repository scan, then `jj root`, then the trail itself,
which keeps a half-removed thread workspace (forgotten by jj, folder left
behind) linked to its project. Each panel shows only its project's jobs
(`cleanupJobs { path }`; the newest job of each repository keeps its rows), so
a run in another project never hides this one's failure. A job that failed, or
finished with a workspace or folder it could not remove, carries a `recovery`:
fix what the reason names (the file-system cause, such as `PermissionDenied`,
stays in the message), then run the guarded preview again; it never suggests a
forced removal. The panel keeps that failure, with a **Review cleanup…** button
that reopens the dialog, until it is dismissed or a later cleanup of the project
replaces it, and the activity timeline records it as `workspace.cleanup-failed`
(attention) on the project's path. `jj_thread_cleanup_jobs` takes the same
`path` and prints each job's repository and recovery.

**Untracked folders** also deletes threads-directory folders and files no jj
workspace owns (forgotten workspaces, stray logs, recovery copies) that were not
modified for the chosen time, never under an hour. Dotfiles (the plugin's own
metadata) stay. An entry counts as owned when its name matches a workspace, it
is jj's recorded root, or a working `.jj` sits inside it: a renamed workspace
folder leaves jj's recorded root stale.

A workspace whose revisions are not on the target bookmark is still offered when
one other local bookmark (git: branch) holds all of them. Its preview row names
that bookmark, and removal rechecks it under the repository lock and leaves the
bookmark and its revisions alone. Uncommitted edits, work spread across several
bookmarks, a conflicted bookmark, a remote-only bookmark and another thread's
`dsh/` branch do not count. A workspace with revisions on no bookmark is never
offered, and automatic and settle cleanup have no preview, so they keep these
workspaces.

A workspace is kept when it holds unlanded revisions, a non-archived Session in
it is working, waiting for an answer or its activity cannot be read, or an
integration is queued. A missing managed thread folder is labeled in the preview;
a missing secondary checkout is listed only when its owning JJ repository still
exists, and can be selected for forgetting only when its root stays absent and
it has no unlanded work or live Session. Cleanup never removes a missing
secondary path, so a folder recreated after preview is left untouched. "Last used" is the latest of its working-copy commit
time, its creation and its last land. A later turn in a thread whose workspace
was removed checks a fresh workspace out from the bookmark. Agents get the same
verb as `jj_thread_cleanup` (`apply: false` previews, `apply: true` waits for
the pass and returns its result), plus `jj_thread_cleanup_jobs` to read the
background trail.

#### Processes left in a removed workspace

A dev server or watcher an agent left running from a thread workspace would
keep its port and files after the folder is gone. With `stopWorkspaceProcesses`
(on by default), every removal — the button, `jj_thread_cleanup`, automatic and
settle cleanup — first stops the Host user's processes whose working directory
is that thread workspace or a folder inside it: SIGTERM, then SIGKILL for
whatever is still inside the workspace after 5 seconds. The preview lists them
per row (`Stops vite, node`), and the job's rows record what happened
(`processes`: `stopped`, `killed` or `failed`).

What it never stops: another user's process, a process with a controlling
terminal (your own shell or a command typed into one: listed as
`kept-terminal`), the DSH Host or any process it runs under, anything outside
the workspace path (a sibling sharing its prefix, `thread-1` vs `thread-10`,
included) and anything in an **Other JJ workspace**. When the Host's own folder
is inside the workspace it stops nothing. The process table comes from `ps` and
`lsof -d cwd` on macOS and `/proc` on Linux; on other platforms, or when the
table cannot be read, nothing is stopped. Each pass leaves a
`jj-integration workspace processes stop` span (`inspect` for the preview) with
the found, stopped, killed and failed counts.

### Automatic cleanup

The Host also runs that same job on its own (setting `autoCleanup`, on by
default): every `intervalMinutes` (60) it cleans the repositories used recently
of the selected `kinds` (`empty` and `integrated`; `untracked` and `stale` are
opt-in) unused for `olderThanHours` (24). The first run waits five minutes after
the Host
starts, a run is skipped while any cleanup job is queued or running, and
disposing the plugin cancels the next run. It uses the same qualifiers as the
button, so a workspace with recent unlanded revisions, a working, waiting or
unreadable Session, or a queued integration is always kept. Each run lands in
the cleanup
trail (`jj_thread_cleanup_jobs` marks it `automatic`) and in the activity
timeline as `workspace.cleaned` — routine when nothing was removed, with the
skip counts (`Skipped 41: 29 activity-unknown, 12 has-work.`) as its detail — or
`workspace.cleanup-failed` on the repository's path when the job failed or left
a workspace behind, as for a manual run. An empty `kinds` list or
`enabled: false` turns it off; settings are read at each run.

A run is scoped to the projects in use: only repositories whose checkout or one
of whose thread workspaces changed within `activeWithinHours` (2) are scanned,
one job per repository, so an idle project keeps its trail clean. The signal is
directory mtimes plus the workspace registry timestamps — never the Session
list — so it stays cheap on a store with a thousand Sessions. `activeWithinHours:
0` restores the old behaviour of one job over every registered repository.

### Automatic fetch

`autoFetch` (off by default) runs `jj git fetch --remote <remote>` (`origin`) in
every registered jj repository every `intervalMinutes` (30), one repository at a
time, so `main@origin` stays fresh for Rebase and the graph. Repositories
without that remote are skipped. A tracked local bookmark follows the fetch the
way jj always does; `fastForwardBookmark` additionally moves an untracked local
bookmark to its remote copy, only when it is a strict ancestor of it, so local
commits are never moved. A failed fetch lands in the activity timeline as
`repository.fetch-failed` (attention) with the command to reproduce it; a moved
bookmark is a routine `repository.fetched`. Each repository leaves a
`jj-integration auto fetch` span with its status.

A git-only repository runs `git fetch <remote>` instead. Fetching never moves a
local git branch, so only `fastForwardBookmark` moves `main` to `<remote>/main`,
and only when `main` is an ancestor of it: where `main` is checked out, that
worktree fast-forwards (edits that block it fail as `repository.fetch-failed`
and leave the branch); elsewhere the ref moves with compare-and-swap. Its span
carries `dshx.fetch.vcs: git`, and git's stderr is credential-redacted before it
reaches the timeline.

### Update DSH

The checkout DSH runs from (its `syncWorkspaceAfterLand` workspace, `default`) can follow `main@origin` without a
chat. This plugin owns the Host half because it already owns both moves it needs, the fetch above and the
`dshx checkout sync` it runs after a land (`WorkspaceSync`); thread-sidebar draws the control because it owns the
restart verbs the update ends with (Settings › About › **Update DSH** and an **Update · N** status-strip item).

- **Check** (`updateCheck`, agent tool `dsh_update_check`, read-only): `jj git fetch --remote <autoFetch.remote>` in that
  checkout (no files move; a tracked bookmark follows the fetch the way jj always does), then **What's new**
  (`::<target> ~ ::<workspace>@`, newest first, at most 50 listed), the bookmark against its remote copy (same,
  remote ahead, local ahead, diverged) and `dshx checkout plan` for the target: files, installs, which plugins
  hot-reload and whether DSH would need a restart. `fetch: false` reads only what is already fetched (the strip polls
  this way).
- **Apply** (`updateApply`, agent tool `dsh_update_apply`, `confirm: true` required, no default): one background job
  that fetches, fast-forwards the bookmark only when it is a strict ancestor of its remote copy, then runs the same
  `dshx checkout sync` a land runs, serialized with land-driven syncs. Its phase, the newest progress lines, the
  rebuilt plugins and "restart needed" stay readable through `updateCheck`; an Activity event records the outcome.
- **Never**: it never pushes, never moves a bookmark backwards or across diverged history (refused with the exact
  `jj rebase` to run), never touches other thread workspaces' revisions, and never restarts DSH. A Host bundle change
  ends with "restart needed", applied with the existing **Restart when idle**. A sync that meets described local work
  is refused by dshx and changes nothing.
- **Where**: `updateCheckout` names the checkout folder on this machine; empty uses the checkout this Host bundle was
  loaded from. A registry install (no jj checkout) gets "unavailable" with what to set. The check also lists the same
  update as shell commands ("Update by hand").
- **Try this change live** (`landImpact`, agent tool `jj_thread_land_impact`, read-only; pulls-review's Land card
  shows it as **Try live**): for a thread workspace, `dshx checkout plan` from that checkout to the thread's newest
  landable commit, grouped by hmr-gate's rule (client-only bundles hot-reload, a changed Host half waits for Restart
  when idle). A thread of another repository, or one with nothing to land, says so. It never lands, syncs or restarts.
- **Limits**: the job lives in Host memory, like cleanup jobs: a Host restart (the usual next step) drops its trail,
  while the checkout itself is the durable record and the next check reads it.

### Settle cleanup

`autoCleanup.onSettle` (off by default) also removes a thread workspace the
moment its last thread is settled or archived: the Host watches the settled ids
thread-sidebar keeps in its `thread-sidebar` settings document, and when a
settle finishes a workspace with nothing left to land, it starts the same
automatic job targeted at that workspace with no age limit. `kinds` still
applies, and the job rechecks unlanded work, activity and queued integrations
before removing, so settling never forces work away. Each settle leaves a
`jj-integration settle cleanup` span with the settled, targeted and removed
counts.

`stopProjectActionsOnSettle` (off by default) cancels the settled Sessions'
Project Checks actions that are still queued or running, such as a dev server a
thread started, before the actions a project flags for the settle itself run.
It leaves a `jj-integration project actions stop on settle` span with the
number it stopped.

Restoring such a thread (Unsettle, Unarchive) needs no extra step: before its
next turn builds its prompt, the Host checks the Session's folder out again from
its repository when it is gone, registers it again and logs
`workspace.restored` (`thread lifecycle restore missing` span).

The activity read is the same Session list a Rebase guard uses (15 s per
attempt, all waiting on the same read). When the Host's Session list stays
unreadable, every Session reads as `activity-unknown` and the run removes
nothing; the skip counts say so.

This replaces `jjc` and `jjw cleanup` from nixfiles for thread workspaces: both
are terminal tools (an fzf picker, day-granularity ages, no knowledge of DSH
Sessions), while the cleanup has to skip busy threads and drop the DSH
registration. `jjc`'s revset is the model for the empty-revision pass, minus the
revisions a live workspace still builds on.

## Git repositories

Every thread-workspace flow runs through one port, `ThreadWorkspaces` ([`thread-workspace-types.ts`](src/thread-workspace-types.ts)),
an Effect service whose two adapters are layers of their own:

| Adapter                                                        | Serves                                     | Thread workspace                                      |
| -------------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------- |
| `JjThreadWorkspaces` ([source](src/jj-thread-workspaces.ts))   | a repository with `.jj` (colocated or not) | a jj workspace `thread-xxxxxx`                        |
| `GitThreadWorkspaces` ([source](src/git-thread-workspaces.ts)) | a repository with `.git` and no `.jj`      | a git worktree `thread-xxxxxx` on branch `dsh/<name>` |

`VcsDetector` picks the adapter from the nearest `.jj` or `.git` above the path (filesystem only, no process), jj first
when one folder holds both, after resolving symlinks; a plain `git worktree` of a colocated jj repository reads as jj,
so the git adapter never manages it. The router (`ThreadWorkspaces.layer`) forwards each call. Shared state, the threads
directory and the land records behind review ranges, lives in `ThreadMetadata`, so both backends read the same files.
Git runs through the shared [`@dshfiles/git-cli`](../git-cli/README.md) (also used by git-worktrees): non-interactive (`GIT_TERMINAL_PROMPT=0`, no editor), bounded
output, a two-minute timeout and one `git <verb>` span per run.

In a git repository the tools, API and UI keep their jj names and behave as follows:

- **Isolate / provision**: `git worktree add -b dsh/<name>` from the bookmark (the local branch, else `origin/<name>`).
  No spare is prewarmed; a git worktree checks out quickly enough without one.
- **Status**: unlanded work is the thread branch's commits the bookmark lacks (the newest 1,000 at most), plus one
  undescribed `working-tree` revision when the worktree has uncommitted edits. Reads stay bounded on any history or
  tree size. A thread git cannot read (a corrupt index, a lock) is left out of the repository list with a logged
  warning naming the folder to run `git status` in, never shown as clean; the other threads still list.
- **Cleanup age**: a thread's last change is the latest of its HEAD commit time, its worktree index and its folder's
  modification time, so a fresh thread cut from an old bookmark is not read as idle since that commit.
- **Integrate (land)**: uncommitted edits stop it as _needs description_ (commit them first). Otherwise the thread
  branch rebases onto the bookmark; a conflict is aborted and reported with its files, leaving the worktree as it
  was. A rebase the user left in progress in the thread is refused with `git rebase --continue` / `--abort` as the
  next step, never aborted for them; an abort that fails is reported instead of being ignored. The bookmark then moves forward only: where it is checked out (usually the main worktree) that worktree
  fast-forwards so its files follow; elsewhere the ref moves with compare-and-swap. `dshx checkout sync` is skipped.
- **Verified automatic integration**: the same Project Checks gate; `git cherry` reports work the bookmark already
  holds as _already integrated_ or _patch-equivalent work_.
- **Discard / cleanup**: removes the worktree and its `dsh/<name>` branch; work is kept unless forced. Other git
  worktrees are _secondary_ workspaces, removed only when clean and fully landed. Git has no dangling empty revisions.
- **Snapshots** (session undo): the same scratch-index commits under `refs/dsh/snapshots/` that
  [`@dshfiles/git-worktrees`](../git-worktrees/README.md) takes; neither HEAD nor the index moves. The refs are shared
  by every worktree of the repository and kept bounded: after each snapshot the newest 200 stay and up to 20 older ones
  are deleted, so a backlog drains over later snapshots. Undoing a turn older than that says so and points at the
  thread's commits and `git reflog` instead.
- **Review ranges**: land records hold commit ids (git has no change id that survives a rebase).

## VCS provider

This plugin serves [`@dshfiles/vcs-provider-port`](../vcs-provider-port/README.md) for jj repositories (priority 100,
so a jj repository colocated with git is jj's) and for git-only repositories (priority 50).

**Behaviour change for git repositories.** Priority 50 is above [`@dshfiles/git-worktrees`](../git-worktrees/README.md)'
10, so with both plugins loaded this plugin now owns plain git repositories for every port caller: a backlog item's
thread isolates according to this plugin's `isolateByDefault` (not git-worktrees' `isolate`), starts from the configured
`bookmark` instead of `HEAD`, and can be integrated; session-undo snapshots are the same `refs/dsh/snapshots/` commits
as before. git-worktrees answers only when this plugin is not loaded.

For jj: `provision` is the same verb as `jj-threads.provision`, and
`snapshot`/`restore` record a workspace's files as the jj operation that snapshotted them and put them back with
`jj restore --from 'at_operation(<op>, @)' --into @`. A restore touches only that workspace's working-copy files:
history, bookmarks and other workspaces stay where they are.

## Revision sections

`@dshfiles/jj-integration/revision-sections` declares `RevisionSections`, a registry of components the jj panel
(`@dshfiles/jujutsu`) renders under a selected revision's details with its repository root, change id (reverse hex, as
`jj log` prints it) and commit id. A plugin adds one with `plugin.add(RevisionSections, { id, order, Component })`
and returns `null` when it has nothing for that revision; the panel renders nothing when no plugin adds one.
`@dshfiles/backlog` lists the items linking to the revision there.

## Revision graph module

`@dshfiles/jj-integration/revision-graph` is the VisualJJ-style lane layout and its SVG row renderer, shared so a
plugin can draw a revision graph without depending on `@dshfiles/jujutsu` (which draws its graph with it;
`@dshfiles/diffs-review` draws the revisions a review selected).

- `RevisionGraphLayout.layoutRevisionGraph(revisions, revisionsById, hideImmutable)` takes structural revisions
  (`GraphRevision`: `commitId`, `parents`, `shortestChangeId`, `immutable`, `bookmarks`) newest first and returns one
  `RevisionGraphRow` per revision in display order. A row with `main`, `master` or `trunk` heads a straight lane 0.
  A link through revisions that are in `revisionsById` but not listed is dashed; a parent missing from
  `revisionsById` ends in a stub. Give a child an unlisted placeholder parent to draw an "elided revisions" link.
- `RevisionGraphCell` draws one row (`revision`: `conflict`, `divergent`, `immutable`, `workingCopy`,
  `workspaces`), sized by `GRAPH_DENSITY.comfortable | compact` and `graphWidthFor(metrics, maxLaneCount)`.
  `GraphLanes` draws a row's `topLanes`/`bottomLanes` straight through a filler row, positioned absolutely inside it.
- Colors are kit `dshx:` utilities in the shared sheet `@dshfiles/ui-styles` injects; no stylesheet to import.

## Agent tools

- `jj_thread_isolate`: before the first code edit, create a dedicated jj workspace for the calling Session from the configured bookmark, even when its cwd is another Session's thread workspace. A repeated call by the same Session returns its own existing workspace, also after a DSH restart: the Session → workspace binding is kept in plugin storage (namespace `@dshfiles/jj-integration-isolated-sessions`), and a binding whose folder is gone is dropped. With `path`, a Session takes back an existing thread workspace of its own repository that no other Session holds — the recovery when a thread's status, land and Open in no longer find the workspace it worked in. The Session cwd stays unchanged, so use the returned absolute path for all file operations and as shell `workdir`; status and rebase tools follow the isolated workspace automatically.

### Workspaces subagents work in

A subagent calls `jj_thread_isolate` itself instead of running `jj workspace add`. Its workspace is then a managed
thread workspace that the subagent's Session owns: [cleanup](#cleanup) keeps it while that Session works or waits for an
answer, and once its work is on the bookmark — `jj_thread_rebase` with the workspace `path` (the parent may call it once
the subagent is idle), or any rebase that keeps the revisions' ancestry — the next automatic pass removes it with its
`node_modules`. A raw `jj workspace add` under the threads directory is also listed, but no Session guards it, and a
`jj workspace forget` leaves its folder for the opt-in `untracked` kind.
[`agent-workspace-cleanup.integration.test.ts`](src/agent-workspace-cleanup.integration.test.ts) pins the flow.

- `jj_project_bookmark`: the main branch of the project holding a path, and which layer chose it.
- `jj_set_project_bookmark`: choose that main branch, or `null` to go back to Automatic.
- `jj_thread_status`: this thread's revisions not yet on the project's main branch and whether it moved.
- `jj_thread_rebase`: rebase this thread's work onto the target bookmark.

## Settings (`jj-integration`)

| Key                                   | Default   | Meaning                                                                                                                                                                           |
| ------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `autoIntegrationScope`                | `none`    | `none` is manual; `isolated` auto-integrates uniquely owned thread workspaces; `all` also isolates new threads by default.                                                        |
| `autoIntegrationExcludedRepositories` | empty     | Absolute repository paths that automatic integration never touches; manual Integrate still works.                                                                                 |
| `isolateByDefault`                    | `false`   | Initial state of the new-thread workspace toggle; `all` scope forces isolation on by default.                                                                                     |
| `bookmark`                            | `main`    | Fallback main branch for a project without its own; see [Main branch per project](#main-branch-per-project).                                                                      |
| `repositoryBookmarks`                 | empty     | `{ repository, bookmark }` per project, set in Settings › Projects; wins over `dsh.project.json` and origin's default branch.                                                     |
| `staleAfterDays`                      | `7`       | Pending work the bookmark moved past and nobody changed for this many days is Stale: out of Ready and the inbox, still landable one row at a time. `0` disables.                  |
| `threadsDirectory`                    | empty     | Parent for thread workspaces; empty uses `<repository>-threads`.                                                                                                                  |
| `askAgentToFixLanding`                | `true`    | Hand Rebase problems back to the thread's agent.                                                                                                                                  |
| `syncWorkspaceAfterLand`              | `default` | Workspace brought onto the bookmark after Rebase (`dshx checkout sync`); empty disables it.                                                                                       |
| `removeFinishedThreads`               | `true`    | Enable automatic removal of inactive, rebased thread workspaces after the configured grace period.                                                                                |
| `removeFinishedThreadsAfterMinutes`   | `15`      | Minutes after the latest rebase to retain a finished workspace; accepts 1–1440.                                                                                                   |
| `stopWorkspaceProcesses`              | `true`    | Stop background processes still running inside a thread workspace before cleanup removes it; see [Processes left in a removed workspace](#processes-left-in-a-removed-workspace). |
| `stopProjectActionsOnSettle`          | `false`   | Cancel a settled thread's queued or running Project Checks actions; see [Settle cleanup](#settle-cleanup).                                                                        |
| `autoCleanup`                         | object    | `{ enabled: true, kinds: ['empty', 'integrated'], olderThanHours: 24, intervalMinutes: 60 }`; see [Automatic cleanup](#automatic-cleanup).                                        |

The settings keys `askAgentToFixLanding` and `syncWorkspaceAfterLand` retain
their names for saved-settings compatibility; their descriptions and UI copy
use **Rebase**.

## Limits

- Git-only repositories cover the thread-workspace flows above, automatic fetch, diffs-review and session undo. The
  revision graph panel stays jj-only ([`@dshfiles/jujutsu` › Git-only repositories](../jujutsu/README.md#git-only-repositories)).
- A thread workspace starts without `node_modules`; run project-specific
  preparation only after the thread starts and only when its memory-note
  conditions match.
- Isolation is a working directory, not a sandbox: a shell command can still
  write anywhere.
- With a custom `threadsDirectory`, the thread sidebar cannot group thread
  sessions under their project.

## Verify

```sh
pnpm --dir plugins --filter @dshfiles/jj-integration test
```

The tests drive real `jj` and real `git` in temporary repositories
([`git-thread-workspaces.integration.test.ts`](src/git-thread-workspaces.integration.test.ts),
[`host-git.integration.test.ts`](src/host-git.integration.test.ts)).
