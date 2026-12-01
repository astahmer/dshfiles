# @dshfiles/open-in-ide

![A thread's header with the Open in Rider button and its tooltip](docs/screenshots/open-thread-in-ide.png)

One click from a thread to its code in your IDE. The **Open in Rider** button in each thread's header sends only the
thread; the Host resolves the folder that thread works in:

- the **thread workspace** (git worktree or jj workspace) the agent moved into with `jj_thread_isolate`, once it did;
- otherwise the thread's own working directory, as this Host's Session controller records it.

The Host runs `/usr/bin/open -a <application> <folder>`. A JetBrains IDE that already has the folder open brings that
window to the front instead of opening a second one.

The same action is in the command palette (**Open thread in IDE**), and the agent has it as `ide_open` (run only when
you ask) and `ide_target` (read-only: which folder would open). An agent that names another thread gets that thread's
folder; its own folder answers only for its own thread.

## What is refused

Nothing opens, and the message says what to do instead, when:

- the thread runs on another host (multi-host mirrors it here): its folder is on that machine, even if the same path
  exists on this one. Open that host's DSH from the remote-host link in the thread header;
- the thread workspace it moved into no longer exists, or a lookup (multi-host, jj-integration, Session controller)
  failed: opening the old project folder instead would be a guess;
- the Host is not macOS;
- the folder does not exist, or the application name is wrong.

## Settings

**Settings › dshfiles-open-in-ide**, applied live:

| Setting        | Default | Effect                                                                                                     |
| -------------- | ------- | ---------------------------------------------------------------------------------------------------------- |
| `application`  | `Rider` | Application name or `.app` path, as `open -a` takes it: `Rider`, `Visual Studio Code`, `Cursor`, `Finder`… |
| `headerButton` | `true`  | Show the header button. Off keeps the palette action and the agent tools.                                  |

## Limits

- macOS Hosts only, and the application opens on the machine that runs the DSH Host: from a phone connected to the
  Mac's DSH, the button opens the IDE on the Mac.
- jj-integration keeps which thread workspace a thread isolated into across DSH restarts. A thread that isolated before
  that binding was stored (or whose binding storage failed) opens its working directory; ask its agent to call
  `jj_thread_isolate` with `path` set to its thread workspace to take it back.

## Verify

```sh
pnpm --dir plugins/@dshfiles/open-in-ide typecheck
pnpm --dir plugins/@dshfiles/open-in-ide test       # the launcher and the thread lookups are faked: nothing opens
pnpm --dir plugins/@dshfiles/open-in-ide test:e2e   # presses the header button; its open request is redirected to target
```
