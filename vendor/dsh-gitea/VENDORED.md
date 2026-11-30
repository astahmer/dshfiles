# Vendored: @goodandready/dsh-gitea

Source: https://github.com/GooDAnDReaDY/dsh-gitea, the published npm package `@goodandready/dsh-gitea@0.7.50`, MIT
(see `LICENSE`). The first commit of this directory is that package unchanged; `git log -- vendor/dsh-gitea` shows
every change made here since.

It is a third-party plugin kept as source, not an owned `@dshfiles` plugin: it keeps its name, its Loader row
(`dsh-gitea`) and its own layout, and the repository's lint, format and workspace-contract checks do not cover it.

## Using it in a profile

Depend on this directory instead of the registry, then install:

```json
"@goodandready/dsh-gitea": "file:/absolute/path/to/checkout/vendor/dsh-gitea"
```

```sh
pnpm --dir ~/.dsh/profiles/web install
```

`@goodandready/dsh-gitea` stays in the profile's `dsh.profile.bundles`. `file:` copies the plugin into the profile's
`node_modules` and installs `semver` there, the layout the registry package had. After a change in this directory,
run the same install again to refresh the copy; DSH loads it at its next restart.

Not `link:`, and not a workspace member: the plugin would then resolve from the checkout, and adding it to the pnpm
workspace made pnpm resolve extra peer variants of the DSH core packages (see `dedupePeers` in `pnpm-workspace.yaml`).

Do not use the plugin's own one-click update: it reinstalls the registry package over this copy.

## Changes from 0.7.50

1. `lib/git-local.js`: one git snapshot per directory runs at a time, and a snapshot is kept for five times the time
   it took to build (at most a minute), counted from when it finished. Upstream cached a snapshot for 2.5 seconds
   counted from when it started and never shared a run in progress, so in a repository whose `git status` takes longer
   (40,000 status lines here) each 4-second status-chip poll started six more git processes on top of the ones still
   running; the Host saturated and the web UI stopped answering. Measured on the live Host after the change: 30 polls
   over 25 seconds started 5 `git status` runs.
2. `test/snapshot-cache.test.mjs`: covers that change (`pnpm --dir vendor/dsh-gitea test`). The unchanged 0.7.50 fails
   its first two cases.
3. `package.json`: `private`, an exact `semver` version, and no `devDependencies` (the published ones were its
   linter).

Not changed: the plugin reads at most 2 MB of `git status` output, so a repository beyond that still shows as clean.

## Updating

Replace the directory with the new published package in one commit, then reapply the changes above that the new
version still needs; the test says whether the cache change is one of them.
