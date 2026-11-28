# Keep Awake

A long agent turn on a laptop ends when the machine idles to sleep. This bundle
holds one OS sleep inhibitor while the Host has something running, and releases
it the moment nothing does.

- macOS: one `caffeinate -i -w <this Host's pid>` assertion, released when DSH exits.
- Linux: `systemd-inhibit --what=idle:sleep --mode=block sleep infinity`.
- Windows: `SetThreadExecutionState` pinned from PowerShell.

## Reference-counted

Turns, subagents and background jobs are reasons. The first reason starts the
inhibitor, further reasons never start another one, and the last reason to end
releases it. A subagent is an Agent, so the runtime agent registry covers both
turns and subagents; jobs come from the job registry, per owner.

The Host reads both registries every five seconds; they are in-memory, so a
turn starting or a job settling is seen on the next tick.

## The setting

`dshfiles-keep-awake.enabled` (default on). Off releases the inhibitor on the
next tick and lets the OS decide, without uninstalling the bundle.

## When the tool is missing

A Host without `caffeinate`, `systemd-inhibit` or PowerShell records one
finding — `inhibitor-unavailable`, naming the tool and the recovery — answers it
from `keep_awake_status` afterwards, and never warns again for that process. The
next busy stretch after an idle gap retries the hold, still without a second
finding.
