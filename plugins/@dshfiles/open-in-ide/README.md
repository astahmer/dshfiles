# @dshfiles/open-in-ide

![A thread's header with the Open in Rider button and its tooltip](docs/screenshots/open-thread-in-ide.png)

One click from a thread to its code in your IDE. The **Open in Rider** button in each thread's header opens the
folder the thread works in:

- the **thread workspace** (git worktree or jj workspace) the agent moved into with `jj_thread_isolate`, once it did;
- otherwise the thread's own working directory.

The Host runs `open -a <application> <folder>`. A JetBrains IDE that already has the folder open brings that window to
the front instead of opening a second one.

The same action is in the command palette (**Open in Rider**), and the agent has it as `ide_open` (run only when you ask)
and `ide_target` (read-only: which folder would open).

## Settings

**Settings › dshfiles-open-in-ide**, applied live:

| Setting        | Default | Effect                                                                                                     |
| -------------- | ------- | ---------------------------------------------------------------------------------------------------------- |
| `application`  | `Rider` | Application name or `.app` path, as `open -a` takes it: `Rider`, `Visual Studio Code`, `Cursor`, `Finder`… |
| `headerButton` | `true`  | Show the header button. Off keeps the palette action and the agent tools.                                  |

## Limits

- macOS only (`open -a`), and the application opens on the machine that runs the DSH Host: from a phone, the button
  opens the IDE on the Mac.
- The thread workspace is known from the moment the agent isolates during this Host's run. After a DSH restart, a
  thread whose agent has not isolated again opens its working directory.

## Verify

```sh
pnpm --dir plugins/@dshfiles/open-in-ide typecheck
pnpm --dir plugins/@dshfiles/open-in-ide test       # the launcher is faked: nothing opens
pnpm --dir plugins/@dshfiles/open-in-ide test:e2e   # tooling/dshx/e2e/features/open-in-ide.feature; never presses the button
```
