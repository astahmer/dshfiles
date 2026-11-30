# @dshfiles/multi-host

Run new threads on other machines. Each machine runs its own stock DSH 0.2
runtime with this plugin installed; this machine reaches it over SSH and keeps
one tunnel open per host, or over a pairing-code link with no SSH at all
([Linking machines without SSH](#linking-machines-without-ssh)). Works on stock DSH 0.2.0-rc.2, no core patch.

![A remote thread open in this client's own chat and composer](docs/screenshots/remote-thread-native.png)

Manage hosts on a dedicated page:

![Answer a remote agent's questions and approvals in this client](docs/screenshots/remote-interactions.png)

![Manage remote hosts and inspect the resource pressure used by Auto placement](docs/screenshots/host-management.png)

Update every host's dshfiles checkout from the same page:

![Update hosts lists each host's sync result, with Retry on a failed host](docs/screenshots/fleet-update.png)

Compare any jj checkout on a host with origin, then sync it without pushing:

![Sync checkout reports incoming and unpushed work, the bookmark, the workspaces and what to do on that host](docs/screenshots/checkout-sync.png)

Edit host sets how much Auto loads a host and whether new threads there fetch
first:

![Edit host with the Auto weight and the fetch-before-new-threads switch](docs/screenshots/host-settings.png)

- **Auto weight** (×1, ×2, ×4): Auto divides each host's resource pressure by
  its weight, so a ×2 host takes about twice the load before another host wins.
- **Fetch jj before new threads**: a thread started there first runs
  `jj git fetch` in its folder, so its bookmarks match origin. Fetch never
  rebases a working copy; a failed fetch still starts the thread and says why.
- **Hidden** hosts leave the destination picker and their threads leave the
  sidebar; nothing is deleted. A remote thread whose host is unreachable offers
  **Hide this host**.
- A host that answered in the last 10 s reads as **Reconnecting…** instead of
  turning red on a short network blip.
- A host running another DSH core version than this machine says so on its
  Hosts row and in a remote thread's header. Neither offers an Update button:
  **Update hosts** syncs the dshfiles checkout, not the core, which stays the
  job of whoever manages that machine. Hosts are never restarted from here.

The dedicated reusable hosts page is **Hosts** in navigation and the Workbench chooser.

## Using it

The New thread bar (rendered by `@dshfiles/jj-integration`) starts with the
**host chip**, inside the composer's location chip ("Where this thread runs"; it reads "Local" while nothing
differs from the default):

- **Local ✓** — the default; nothing changes.
- **A host** — each registered host with a status dot (green: connected, with
  the round-trip in ms; grey: not connected yet; red: the last error).
  Opening the menu pings every host once. When an SSH host's ping fails, the
  menu runs the same stepwise test as **Diagnose** and names the hop that
  broke (`SSH login failed · …`, `DSH runtime failed · …`, `multi-host
identity failed · …`) instead of the runtime's last error. Below the list,
  each failing host shows that hop's recovery and a **Diagnose** button that
  tests again; the chip's tooltip repeats the selected host's recovery.
- On the Hosts page, **Diagnose** appears on SSH rows with a runtime error. It
  tests SSH login, DSH runtime and multi-host identity, shows the failed hop and
  recovery path, and can copy the report.
- **Add host…** — choose an SSH destination from a searchable picker of
  `~/.ssh/config` aliases (following `Include`) and plain `known_hosts` names,
  or choose a custom destination for `user@host`. Give it a name, then use
  **Find** to list DSH homes under the remote user's home that publish a launch
  file and select the right one. **Test connection** shows each step (SSH login,
  DSH runtime, multi-host identity) with its time. **Add host** pins the
  runtime's identity and selects it.
- **Manage hosts…** — opens the dedicated **Hosts** page (also in the sidebar).
  Every registered host is listed in the destination picker's order: drag a
  row or use the up/down arrows to reorder, the eye hides a host from the
  picker without deleting it (its runtimes, threads and remote data stay), and
  reconnect, edit and remove stay on the row. **Add folder** registers an
  existing remote directory; **Clone project** clones an HTTPS or SSH Git URL
  into a remote path and registers it as a workspace. Local-file copying is an explicit second
  step: scan untracked files, optionally opt in to scanning ignored files, then
  select each file individually. Nothing is preselected; common credential-like
  filenames are blocked and `node_modules` is excluded. Review the remaining
  names before selecting them, since file contents are not inspected. Transfers
  cap at 128 files / 50 MB. Existing remote files are never overwritten;
  symlinked destination paths refuse the copy without undoing the clone.
  The Run on menu

  pre-fills the current project path; the Hosts page accepts a local path too.
  **Add host** keeps the dialog, with the SSH destination picker,
  **Find** and the stepwise **Test connection**. Removing keeps remote data and
  the local record of threads started there; they come back if the host is added
  again.

With a host chosen:

- The folder chip browses **that host's** folders (served by its multi-host,
  because stock headless runtimes refuse `directoryPicker.list`) and lists its
  projects (its jj-integration's projects, else its registered workspaces) and
  folders of earlier threads there.
- When the host runs `@dshfiles/jj-integration` and the folder is a jj
  repository, the bookmark and **workspace** chips come from the host; sending
  creates the isolated workspace there.
- Starting a remote thread opens an empty Session on that host in the same
  native chat and composer used for local threads; it does not create a local
  Session. The composer keeps its model/reasoning selector, file attachments,
  and `@` file references, with those operations routed to the Session's owner.
  Existing command, prompt, queue, plan, permission, todo, and jj/workspace
  surfaces remain subject to the capabilities available from the remote Host.
  If the runtime is unreachable, the native composer stays visible and keeps the
  draft; its send is refused until the owner is reachable. A message that names
  this machine is refused before it leaves: an `@` mention under this machine's
  home or `~` (a path inside the thread's folder is fine, and so is a path in
  plain prose), and an attachment uploaded for another thread. The composer keeps
  the draft and says how to recover.
  The ownership boundary and unsupported surfaces are described in
  [docs/remote-thread-architecture.md](docs/remote-thread-architecture.md).
- The started thread opens in the main area as a **normal thread of this client**:
  this Host mirrors the remote Session, so the native chat, its live transcript,
  and this machine's own composer (commands, references, attachments, queue,
  stop) work on it. **Open on remote host** opens the host's own DSH in a new tab
  on a stable loopback origin, on that same thread. If the host drops, the composer keeps its draft and the message is
  refused until the host is back.
- The **Remote threads** list shows every thread on every registered host,
  grouped by host and newest first: threads started from here keep their title,
  threads started on the host itself (its own UI or another machine) carry a
  muted **started on host** badge and are titled by their folder. A row opens the
  thread in this client like any other. Status is polled only while that list is
  open. An offline host shows one muted "unavailable" line and still lists the
  threads started here. A row's own menu and hover strip archive or restore it
  through this plugin on the runtime that owns the Session, and the runtime's
  archived set decides whether the row sits in an active group or Archived.
- While a thread is open here, a question its remote agent asks opens in this
  client's own question card, with the same countdown, **Take time** and plan
  review, and the answer goes to the runtime that owns the thread. A question
  that outlives its wait stays answerable as usual. The first answer from any
  client wins, including the host's own UI, and the other card closes.
- ![A remote tool call waiting on approval in this client](docs/screenshots/remote-interactions-approval.png)

  A tool call that needs approval opens the same way, with the reason and the
  command: **Allow once** and **Reject** (or Enter and Escape with the details
  focused) go to the runtime that owns the thread, which decides whether the
  request is still waiting. No agent can answer one; there is no tool for it.

- ![A terminal tab on a remote thread offering the host's own DSH](docs/screenshots/remote-terminal-handoff.png)

  A terminal belongs to the machine the thread runs on. **New terminal** on a
  remote thread, however it is opened, shows **Open terminal on host**, which opens
  that thread in the host's own DSH.

- **Open on remote host** in the mirrored thread header opens the owner's DSH on
  that same thread.
- The thread sidebar shows a **Remote** section: every thread started from
  here, badged with its host and whether its connection is open. A row opens the
  mirrored Session; a brand-new thread appears in the sidebar as soon as the host
  reports it. When a remote workspace shares a Git origin with a local project,
  its row joins that project's group and keeps the host badge; unavailable origins
  leave its existing host-specific group unchanged.

## Setting up a remote host

1. SSH from this machine must work in BatchMode (agent or key) and the host
   key must already be in `known_hosts`; unknown or changed keys are refused.
2. On the host, run DSH 0.2 on loopback with a profile that includes
   `@dshfiles/multi-host` (and `@dshfiles/jj-integration` for bookmarks and
   isolation), e.g. a systemd user service with linger:
   `dsh --profile <name> --host 127.0.0.1 --port 0 --no-open`.
3. The runtime writes `$DSH_HOME/plugins/multi-host/launch.json` (0600, in a
   0700 directory) with its tokenized loopback URL and removes it when it
   exits. A DSH started through the nixfiles `dsh-web` supervisor also records
   `$DSH_HOME/runtime/web-url`, which is read as a fallback. The current
   supervisor still needs to enforce private permissions on pre-existing paths
   and redact launch URLs from service logs; do not rely on that fallback for a
   durable deployment until its owner fixes and verifies both.
4. Add the host from the chip. Nothing is installed on the host by this
   plugin; provisioning stays with whoever manages that machine.

## Provisioning and remote administration

The same plugin is the agent's hands on that machine. Each verb is one dshx
method with a `multi_host_*` tool:

- `multi_host_exec` — one bounded command (120 s, 128 KB of output) with its
  exit code and both streams, for a machine that is not set up yet.
- `multi_host_doctor` — read-only facts plus diagnostics: a Nix Node build DSH
  cannot boot, an fnm-managed official Node that is available, a profile pinning
  a core version the runtime does not run, a missing launch file, a moving
  checkout with conflicts, and a pnpm that installs globals into a shared virtual
  store (`enableGlobalVirtualStore=true`), where the globally installed dsh
  cannot resolve its own dependencies.
- `multi_host_provision` — the whole setup as ordered, state-checked steps:
  `node`, `checkout`, `install`, `build`, `cli`, `profile`, `runtime`.
  `dryRun: true` returns the plan and commands without touching the machine;
  `confirm: 'next'` (default) runs exactly one step per call, so every step is
  its own opt-in; `confirm: 'all'` runs the named steps in order. A step already
  satisfied from the machine's own facts is skipped, never repeated, and a step
  needing something no plugin may install (fnm on a machine without it) comes
  back `blocked` with the reason. The `cli` step installs with
  `--config.enableGlobalVirtualStore=false`: pnpm 12's shared global virtual
  store leaves the installed dsh unable to resolve its dependencies, and the
  runtime then fails at startup with `typert-loader … Cannot find package 'zod'`.
  A failed `cli` step comes back with that recovery command in its `hint`.
- `multi_host_runtime_status` / `multi_host_runtime_control` /
  `multi_host_runtime_logs` — whether the headless runtime is up, start it with
  an official Node build and a free loopback port, stop it (refusing a pid that
  is not that machine's DSH web), read its bounded log tail.
- `multi_host_checkout_sync` — the Hosts page's **Sync checkout**: compare any
  jj checkout with `<bookmark>@origin`, then rebase it. See
  [Keeping checkouts in sync](#keeping-checkouts-in-sync).
- `multi_host_update` — the Hosts page's **Update hosts** for one host: fetch,
  then the host's own `dshx checkout sync` rebases, installs and rebuilds what
  changed and says whether DSH there needs a restart. `apply: false` is a dry
  run reporting incoming and unpushed revisions. It never restarts the host, and
  only commits on `main@origin` reach it.

Agents can also hand work to another machine: `multi_host_delegate` runs a task
as a thread on a named host, or on the least-loaded visible SSH host when no
host is named, waits for the turn and returns its final answer. A question on the
host, a failed turn or a wait that runs out comes back with the thread id to
follow; cancelling the call stops the remote turn.

## Linking machines without SSH

Two machines that both run DSH with this plugin can link with a pairing code
instead of SSH, and link both ways, so an agent on either one can start threads
and `multi_host_delegate` work on the other while both are online.

![Link this machine on the Hosts page, with Pair a machine and a Link back row action](docs/screenshots/linked-machines.png)

1. On the machine to reach, open **Hosts → Link this machine** and turn
   linking on (`multi_host_link_configure { enabled: true }`). It is off by
   default. The link gateway listens on this machine's Tailscale address, port 3459.
2. Make a pairing code there: **New pairing code** (`multi_host_link_offer`).
   It works once, for ten minutes, and comes with a pairing link
   `http://<address>:3459/link#code=ABCD-EFGH-JKMN`.
3. On the other machine, **Hosts → Link this machine → Pair a machine**: paste the link
   (`multi_host_link_pair { link }`). The first machine becomes a host there.
   **Link back** (on by default; `linkBack: true`) has it pair the other way
   at once, which needs linking on here too and one of these addresses reachable
   from there. An existing SSH or paired host can link back later from its row
   (`multi_host_link_back`).

| Listen mode | Binds                     | Use it when                                                                                           |
| ----------- | ------------------------- | ----------------------------------------------------------------------------------------------------- |
| `tailscale` | the 100.64.0.0/10 address | both machines are on one tailnet (default). WireGuard encrypts the traffic; no port faces the LAN.    |
| `loopback`  | `127.0.0.1`               | `tailscale serve`, a reverse proxy or an SSH `-R` forward fronts it; set **Advertise URL** to that.   |
| `all`       | every interface           | a trusted LAN without Tailscale. Plain HTTP: pairing from another machine needs **Allow plain HTTP**. |

What a link grants and how it is kept:

- A linked machine gets what this DSH's own browser gets: it can start, read
  and steer threads, run tools in them and browse folders. Link only machines
  you would hand this DSH's launch URL.
- Pairing trades the code for a random 256-bit credential. This machine stores
  only its SHA-256 (`plugins/multi-host/links.json`, 0600); the paired machine
  stores the credential in its own `links.json`, never in the host directory.
  Codes live in memory only; ten failed or successful redeems a minute are the
  most the gateway accepts.
- The gateway proxies to the loopback-only native listener with the native
  session cookie it mints itself. The peer's cookies never reach DSH, and DSH's
  cookies never leave the machine.
- **Unlink** (`multi_host_link_revoke`) removes the credential and closes that
  machine's open requests and sockets at once. It pairs again with a new code.
- A pairing link over plain HTTP outside Tailscale (`100.64.0.0/10`, `*.ts.net`)
  and loopback is refused unless **Allow plain HTTP** is set, since the
  credential would cross the network in clear.
- A paired host has no shell here: Doctor, provisioning, Update hosts, Sync
  checkout, clone and project origins stay SSH-only. An HTTPS front that routes by
  `Host` header does not work, because the paired machine sends `127.0.0.1`.

Provisioning never installs a package manager or edits the machine's own setup:
a missing fnm or a stale nixfiles is reported, not patched. It also never
rewrites another machine's checkout without `apply`.

## Keeping checkouts in sync

Hosts share work through origin and nothing else. **Sync checkout** on a host row
(or `multi_host_checkout_sync`) fetches, simulates the rebase off disk and
reports, for one jj checkout and one bookmark:

- **Incoming**: revisions on `<bookmark>@origin` this checkout lacks.
- **Not pushed**: revisions under the working copy or on the local bookmark that
  origin lacks. Undescribed or `wip` revisions are local edits and ride a sync.
  Described ones origin already holds drop out.
- **Bookmark**: where it points here and on origin, and both sides of a conflict.
- **Workspaces**: which workspace this checkout is, the others sharing the
  repository and the threads this machine started in them.

Confirming rebases the checkout onto the commit the report showed. A sync
**never pushes and never moves a bookmark**: publishing stays a person's act on
the machine that holds the work, so the report names the push command instead.

| Report              | Why it refuses                                 | Way forward                                      |
| ------------------- | ---------------------------------------------- | ------------------------------------------------ |
| `unpushed-work`     | Described work origin lacks.                   | Rebase and push it, or mark it `wip`.            |
| `conflicted`        | The rebase would conflict; files are listed.   | Rebase by hand, or set the work aside.           |
| `bookmark-conflict` | Here and origin moved the bookmark apart.      | Keep the local commits, or follow origin.        |
| `workspace-busy`    | Another workspace is built on these revisions. | Finish or move that work.                        |
| `stale`             | Another workspace rewrote this working copy.   | `jj workspace update-stale`, saving edits first. |
| `moved`             | The checkout changed after the report.         | Check again.                                     |

Each refusal leaves the checkout as it was and carries the exact commands for
that host. The simulation, the check and the undo run as one remote script, so a
dropped connection cannot strand a rebase. A preview fetches, which moves remote
bookmarks and can surface a bookmark conflict, but changes no file.

## How it works

- **Directory** (`plugins/multi-host/directory.json`, 0600): hosts
  `{id, name, sshTarget}` and runtimes `{remoteHome, pinned identity, stable
origin port, lastSeen}`. Launch tokens are not stored; they are read over SSH
  at connect time and exchanged for an HttpOnly cookie held in memory.
- **Connection pool**: one gateway per runtime (`ssh -N -L` to the remote
  loopback port, or a loopback forward for another DSH on this machine), keyed
  by a generation id, closed after 5 idle minutes or when ssh exits. A read
  that fails because the connection dropped retries once on a fresh one; a
  mutation never replays and reports `unknown-mutation-outcome` instead.
- **Identity**: every new connection checks the runtime id, profile, home leaf
  and protocol pinned at registration; a different runtime behind the same
  address is refused.
- **Threads** (`plugins/multi-host/threads.json`): `{runtimeId, sessionId, cwd,
title}` for threads started here, so the sidebar and view can list them.
- **APIs**: `multi-host` v1 is owned by this package, so other plugins' clients
  call it (`@dshfiles/multi-host/destination` exports the contract and the UI
  pieces). Remote plugin calls are allowlisted to jj-integration's
  `projects`, `destination`, `provision` and `noFolder`, plus the thread actions
  of `sessionJjCall`, scoped to the Session's folder; native calls to the
  session list/search/create/prompt/page/cancel/rename/fork and archive
  methods. `runtimePeerRead` lets another plugin of this Host read a remote
  runtime through a closed list of read-only calls (`remotePeerReadCalls`:
  the backlog's `peerInfo`, `peerOpsSince` and `peerFiles`, for its peer
  replication); the remote failure code comes back as the result code. Remote
  plugin failures may also include JSON object details, redacted by the dshx
  caller and omitted when they exceed its 8,192-character bound. Add a call
  there only when it reads and never writes on the remote runtime.

## Compared with bb and t3code

|                                   | bb (desktop build)                                      | t3code nightly                                             | multi-host                                                            |
| --------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------- |
| Transport                         | enrolled daemon, WebSocket to server                    | `ssh -L` to `t3 serve`                                     | `ssh -L` to `dsh web` (BatchMode, strict host keys)                   |
| Add host                          | enroll key + `curl \| sh` command, poll until connected | Settings → Connections, ssh config/known_hosts suggestions | chip → Add host…, same suggestions, Find + stepwise Test              |
| Provision remote server           | install script                                          | automatic on SSH connect: release archive, lock, serve     | stepwise opt-in `multi_host_provision` (node → runtime), `doctor`     |
| Persistent connection / reconnect | heartbeat 5 s, backoff 1–30 s                           | supervisor, backoff 2 s–5 min                              | pooled tunnel, lazy reconnect, ping on menu open, manual Reconnect    |
| Remote folders / branches         | `host.browse_directory`, `list_branch_options`          | env `filesystem.browse`, `vcs.listRefs`                    | host's multi-host listing, host's jj-integration                      |
| Run and follow a thread           | RPC + event upload                                      | per-environment WebSocket                                  | create + prompt over the native API, transcript polled                |
| Sidebar                           | "By machine" grouping                                   | machine icon on foreign threads                            | Remote section with host badges                                       |
| Offline send                      | queued                                                  | blocked with toast                                         | blocked with Reconnect                                                |
| Credentials                       | hostKey file 0600                                       | system ssh + askpass, safeStorage                          | system ssh agent/keys only; no password prompt                        |
| Pairing without SSH               | —                                                       | `t3 pair` token/QR, Tailscale routes, T3 Connect relay     | pairing code over Tailscale, loopback or LAN; link back both ways     |
| Automatic placement               | —                                                       | Auto balance (cpu × free memory, 15 s freshness)           | Auto: lowest max(load/cores, memory used)                             |
| Terminals                         | Open on the host                                        | **Open terminal on host** in the terminal tab              |
| Fleet update                      | —                                                       | Update Everything dialog, version-mismatch banner          | Update hosts dialog (sync + rebuild, restart left to you), drift line |
| Delegate across machines          | —                                                       | `delegate_task` with `target.environmentId`                | `multi_host_delegate`: host or Auto, waits for the answer             |

## Limits

- A remote thread is a Session of another runtime, mirrored into this Host:
  `session/list`, `follow`, `page`, `prompt`, `cancel` and `updateQueue` forward
  to the runtime that owns it, so the native chat and composer work. Model
  catalogs, attachments and `@` references resolve on that runtime too; the
  remaining slices are listed in
  [docs/remote-thread-architecture.md](docs/remote-thread-architecture.md).
- The agent preset chip of the New thread row does not apply to remote
  threads; the model is picked in the remote composer.
- No relay: a paired machine must reach the other's link gateway directly
  (Tailscale, LAN or a front you run).
- No password or keyboard-interactive SSH (BatchMode only). Provisioning runs
  over that key only and leaves fnm, Home Manager and other machine setup to
  whoever manages the machine.
- The sidebar's Remote section still lists only threads started from this
  machine; threads created directly on the host appear in the Remote threads
  list, not the sidebar.
- The remote transcript is polled (1.5 s while a turn runs, 8 s idle), not
  streamed; the conversation is still written and read on the host.
- While a browser is open on this DSH, it follows every visible host with threads
  recorded here, so a thread you have not opened still shows under **Needs you**
  with its question or approval. Threads started on a host and never recorded
  here are not followed. When no browser is reading, the connections close after
  about a minute, and an unreachable host is retried at most once a minute. A
  child Session's question is not offered, because the owner refuses to ask from
  one. A child agent's request for wider access is refused by the owner without
  asking anyone, as it is on that host.
- A remote thread's repository works from here: the workspace control, the
  integrate offer, the JJ side panel (graph, details, diffs, prepared actions) and
  the composer's changes bar all read from the runtime that owns the thread.
  `sessionJjCall` (`multi_host_session_jj`) and `sessionRepositoryCall`
  (`multi_host_session_repository`) reach that thread's folder, or a repository id
  the owner issued for it, and nothing else on the machine; another path is
  refused here before it leaves. The host needs `@dshfiles/jujutsu` installed for
  the panel. Global panels with no thread still read this machine.
- A land from this client names the thread, so its owner waits for that running
  agent. The host's own Land page does not see a thread started from here as
  running, because the owner lists no Session against that workspace.
- The Land page lists the thread workspaces of every visible host, under
  `<repository> · <host>`, for threads recorded on this DSH. **Land** and
  **Remove workspace** run on the host that owns the thread. A host that does not
  answer is named at the top of the page.
- LSP is not advertised by remote runtimes (unchanged from earlier
  validation).
- Each SSH tunnel is recorded in `plugins/multi-host/tunnels/` while it is open.
  Starting DSH stops (SIGTERM, then SIGKILL) the recorded forwards whose DSH
  process is gone, so a restart reopens every runtime's pinned loopback origin;
  a forward still owned by a running DSH is left alone. A pinned origin held by
  anything else fails naming that port and process, and is never stopped by
  this plugin.

## Checks

`pnpm build`, `pnpm test`, `pnpm typecheck` from this package. The live SSH
suite runs only when `MULTI_HOST_SSH_TARGET` and `MULTI_HOST_SSH_HOME` point at
a host running DSH with this plugin; the remote-administration suite runs
read-only checks (doctor, exec, runtime status and logs, a provisioning dry-run,
a checkout-sync dry-run) when `MULTI_HOST_SSH_TARGET` is set.

The manual [SSH smoke](../../../tooling/dshx/scripts/smoke-multi-host-ssh.mjs)
creates remote sessions/files and restarts its selected user service. It has no
host defaults and requires `MH_DISPOSABLE_TARGET=1`,
`MH_ALLOW_REMOTE_MUTATIONS=1`, `MH_SSH_TARGET`, private `MH_SSH_KEY`, a
`MH_KNOWN_HOSTS` file not writable by group/other, `MH_UNIT`, `MH_WS`, and
`MH_REMOTE_HOME`; optional `MH_SSH_PORT` is a TCP port from 1 to 65535 and
defaults to 22. It rejects unknown host keys and reads launch metadata from
files, never the journal. It ignores per-user SSH config, so `MH_SSH_TARGET`
must be a literal host/IP that matches the supplied known_hosts entry. Run it
only against a disposable Linux service.
Tests cover fail-closed configuration, individual opt-ins, port bounds,
known_hosts permissions, shell-safe paths, and launch-URL redaction without
starting DSH. A separate test validates the strict SSH options against an
ephemeral high-port loopback-only sshd, always stopping its owned process group;
it does not contact a remote host or prove DSH lifecycle behavior. Runtime evidence is in
[docs/validation.md](docs/validation.md), [remote-thread-composer research](docs/research/remote-thread-composer/README.md); why runtimes are federated rather
than proxied, and the rules that follow, are in [docs/design.md](docs/design.md).
Durable supervision of a remote host is still open:
[plans/multi-host](../../../plans/multi-host/README.md).
