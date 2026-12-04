# @dshfiles/open-in-ide

![A thread's header with the Open in Rider button and its tooltip](docs/screenshots/open-thread-in-ide.png)

One click from a thread to its code in your IDE. The **Open in Rider** button in each thread's header sends only the
thread; the Host resolves the folder that thread works in:

- the **thread workspace** (git worktree or jj workspace) the agent moved into with `jj_thread_isolate`, once it did;
- otherwise the thread's own working directory, as this Host's Session controller records it.

On a macOS Host, the Host runs `/usr/bin/open -a <application> <folder>`. A JetBrains IDE that already has the folder
open brings that window to the front instead of opening a second one.

On any other Host (a Linux VPS reached over Tailscale, say), nothing starts on the Host. It answers with a
`jetbrains-gateway://connect#…&type=ssh&deploy=false` link, and your browser opens it on your computer: JetBrains
Gateway connects back to the Host over SSH with your own keys and opens the project in the IDE backend Gateway already
installed there. The project is the single `.sln`/`.slnx` at the folder's root when there is exactly one, else the
folder. A toast offers **Open link** again, for browsers that ignore a protocol link no click started. The `ide_open`
tool returns the same link for you to click.

The same action is in the command palette (**Open thread in IDE**), and the agent has it as `ide_open` (run only when
you ask) and `ide_target` (read-only: which folder would open). An agent that names another thread gets that thread's
folder; its own folder answers only for its own thread.

## What is refused

Nothing opens, and the message says what to do instead, when:

- the thread runs on another host (multi-host mirrors it here): its folder is on that machine, even if the same path
  exists on this one. Open that host's DSH from the remote-host link in the thread header;
- the thread workspace it moved into no longer exists, or a lookup (multi-host, jj-integration, Session controller)
  failed: opening the old project folder instead would be a guess;
- `launch` is `open` and the Host is not macOS (set `launch` to `gateway` or `auto`);
- Gateway mode finds no backend for the application under `~/.cache/JetBrains/RemoteDev/dist` on the Host: connect
  once with Gateway (Remote Development › SSH) so it installs one, or set `idePath`. A configured `idePath` that does
  not exist is refused, naming that setting;
- the folder does not exist, or the application name is wrong.

## Settings

**Settings › dshfiles-open-in-ide**, applied live:

| Setting        | Default | Effect                                                                                                                                                   |
| -------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `application`  | `Rider` | Application name or `.app` path, as `open -a` takes it: `Rider`, `Visual Studio Code`, `Cursor`, `Finder`… In Gateway mode it names the backend to find. |
| `headerButton` | `true`  | Show the header button. Off keeps the palette action and the agent tools.                                                                                |
| `launch`       | `auto`  | `auto`: `open -a` on a macOS Host, a Gateway link elsewhere. `open`: always `/usr/bin/open` (macOS only). `gateway`: always a link.                      |
| `sshHost`      | empty   | Gateway: the name your computer reaches the Host by over SSH (a Tailscale name). Empty uses the Host's `os.hostname()`.                                  |
| `sshUser`      | empty   | Gateway: the SSH user. Empty uses the user that runs the Host.                                                                                           |
| `sshPort`      | `22`    | Gateway: the SSH port.                                                                                                                                   |
| `idePath`      | empty   | Gateway: the backend folder on the Host. Empty picks the most recently modified `dist` directory whose name contains the application.                    |

## Limits

- With `open -a` (a macOS Host), the application opens on the machine that runs the DSH Host: from a phone connected to
  the Mac's DSH, the button opens the IDE on the Mac.

### Remote Hosts (Gateway)

- Your computer needs JetBrains Gateway (or Toolbox) installed, and SSH access to the Host with your own keys. The
  plugin handles no SSH key, downloads nothing and installs no backend: connect once with Gateway (Remote
  Development › SSH) so it installs the backend on the Host.
- The link names the Host's own host name and user unless `sshHost`/`sshUser` say otherwise; behind Tailscale, set
  `sshHost` to the name your computer resolves.
- The link carries paths, the host, port and user only: no secret.
- jj-integration keeps which thread workspace a thread isolated into across DSH restarts. A thread that isolated before
  that binding was stored (or whose binding storage failed) opens its working directory; ask its agent to call
  `jj_thread_isolate` with `path` set to its thread workspace to take it back.

## Verify

```sh
pnpm --dir plugins/@dshfiles/open-in-ide typecheck
pnpm --dir plugins/@dshfiles/open-in-ide test       # the launcher, the thread lookups and the Host home are faked: nothing opens
pnpm --dir plugins/@dshfiles/open-in-ide test:e2e   # presses the header button; its open request is redirected to target
```
