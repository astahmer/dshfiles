# Pull request viewer

![Browse every pull request involving you](docs/screenshots/pull-request-inbox.png)

![Read a thread's pull request in the thread](docs/screenshots/thread-pull-request-view.png)

![Start a thread on a pull request's branch](docs/screenshots/pull-request-start-thread.png)

A pull request viewer for DSH: every GitHub pull request involving you on one page, one pull request read in a
Summary, Timeline and Code view, the same view inside the thread a pull request is linked to, and **Start thread** to
work on a pull request's branch in a workspace of its own. Merging, reviewing and commenting stay on GitHub, one click
away (**GitHub** in every header).

## The Pull requests page

**Land › Pull requests**, also **Pull requests** in the command palette and the New tab view chooser.

- **List.** Every pull request the signed-in `gh` account wrote, was asked to review (directly or through a team),
  is assigned to, is mentioned in or commented on, grouped **Authored**, **Review requested**, **Others**. A row shows
  the state (open, draft, merged, closed; a triangle on an open pull request with conflicts), `#n` and title, the checks
  and review-decision glyphs, the size once known, the author, repository, up to three labels and the age.
- **Filters.** Search (GitHub qualifiers such as `label:bug`, `author:octocat`, `review:approved`, `draft:true` pass
  through; `is:`, `repo:`, `sort:` and the scope qualifiers the filters own are dropped), involvement (All,
  Reviewing, Authored), state (Open, Closed, Merged, All states), repository, and sort (**Merge readiness**: approved
  and passing, passing, other, closed, conflicting, smaller first; or **Recently updated**). The filters are kept per
  browser.
- **Detail.** A row opens the pull request beside the list (below 42rem the list and the detail take the pane in
  turn; Escape closes it). The header carries the repository, `#n` in its state colour, the title, author and age,
  `base ← head` (copy the branch), the file count and size, and **Start thread ▾**, **Link to thread**, **GitHub**,
  copy link and Refresh.
  - **Summary**: reviewers with their verdict ring (green approved, red changes requested, faded when the verdict
    predates the head commit), assignees, labels, unresolved review threads, whether it can merge and why not, the
    description, the checks (open by itself when one failed) and the threads that link it.
  - **Timeline**: newest first along one line: comments, reviews, commits (a run of commits folds into one row),
    opened, merged, closed, reopened, ready, draft, force-push and review-request events.
  - **Code**: the diff in the kit's `PatchView` (`@pierre/diffs`), stacked or split, with the changed files beside it
    to jump between.

## Start a thread on a pull request's branch

**Start thread ▾** in every pull request header (the page and a thread's Pull request view) starts a new thread in a
new jj workspace or git worktree checked out at the pull request's branch.

The menu lists each registered project with a remote for the repository the branch lives in: the base repository, or
the fork for a pull request from one. Remotes are read from git's own config, so an `insteadOf` rewrite does not hide a
GitHub remote. Each row says what its workspace starts from:

| Project        | Starts from                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------- |
| jj repository  | the remote bookmark `<branch>@<remote>`, which jj-integration fetches before it cuts the workspace            |
| git repository | `<remote>/<branch>`, fetched first (`git fetch <remote> +refs/heads/<branch>:refs/remotes/<remote>/<branch>`) |

A project that cannot start stays in the list with the reason and what to do: add the fork as a remote, or turn on a
plugin that makes workspaces (jj-integration, or git-worktrees with its `isolate` setting). With no matching project,
the menu names the repository to clone and add as a project.

Choosing a project:

1. fetches the branch (git projects);
2. asks the version-control plugin that claims the project (jj-integration, else git-worktrees, through
   `@dshfiles/vcs-provider-port`) for a workspace of its own from that base. When it does not isolate, Start thread
   stops with the setting to change: it never starts the thread in the project checkout instead;
3. starts a thread there titled `#<n> <title>`, with no prompt, so nothing is sent to a model;
4. links the pull request to the thread and adds one prompt instruction naming the pull request and how to push to it
   (`jj bookmark track` / `set` / `jj git push --bookmark <branch>`, or `git push <remote> HEAD:<branch>`; only when you
   ask);
5. opens the thread.

The thread opens as a new, empty thread in that workspace, ready for your first message. Nothing is pushed. As after
any thread started from a bookmark, jj-integration then prepares a spare checkout of the same base for the next one.
To undo, discard the workspace from **Land › Workspaces** and archive the thread, as for any thread workspace.
The thread's header may offer **Land**: jj-integration counts the pull request's commits as the workspace's work, so
landing would bring them into your local main branch. Push to the pull request instead; the thread's instruction tells
its agent the same. A failure names the step that failed and the command or setting that fixes it; when the workspace was made
but the thread did not start, it gives the workspace's path.

## A thread's pull request

Each thread has a **Pull request** page in its thread panel, beside Changes and Traces; the palette's **Show this
thread's pull request** opens it. It shows the pull requests linked to the thread in the same detail as the page
(with **Unlink** in place of Link to thread), switches between several, and opens on the first open one.

With nothing linked it offers:

1. the open pull request of the thread folder's jj bookmark (the nearest one above trunk) or git branch, with **Link**;
2. a field that takes a github.com pull request URL, or `#42` in the thread's repository;
3. **Browse your pull requests**, the page above, whose **Link to thread** links any top-level thread.

Links are [`@dshfiles/pull-requests`](../pull-requests/README.md)' own, so its watcher, the Land card's pull request
state and the agent's `pull_request_list` / `pull_request_link` / `pull_request_unlink` see the same ones; this plugin
stores none of its own. Without that plugin, the views say so and the page still works.

## Settings

Namespace `dshfiles-pull-request-viewer`, applied live:

| Setting                      | Default | Effect                                                                                                                                                                                                                                      |
| ---------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `autoLinkBranchPullRequests` | `false` | When a top-level thread's turn ends, look up the open pull request of its bookmark or branch and link it. At most once per thread every five minutes; a pull request this linked and someone unlinked is remembered and never linked again. |
| `listRefreshMinutes`         | `5`     | How often the page reads GitHub again while it is on screen; `0` reads only on open and Refresh.                                                                                                                                            |

Auto-link is off by default because each check spends a jj or git run and one `gh` call.

## Agent tools

Bound to the same Host methods as the page. All read-only except `pull_request_start_thread`:

- `pull_request_inbox` — the list, with the page's filters.
- `pull_request_view` — one pull request: description, branches, size, mergeability, reviewers, checks and the latest
  conversation.
- `pull_request_files` — the changed files and up to 60,000 characters of the diff.
- `pull_request_for_branch` — the open pull request of a folder's bookmark or branch (the calling thread's folder by
  default).
- `pull_request_checkout_targets` — the projects Start thread would list, with each one's base or why it cannot start.
- `pull_request_start_thread` — Start thread for one of those projects. It creates a workspace and a thread, so its
  description tells the agent to call it only when you asked.

## How it reads GitHub

Every read goes through the installed `gh` and its own login; nothing here reads, prints or stores a token.
GitHub.com only.

- The list is two `gh api graphql` searches run at the same time (`involves:@me` and `review-requested:@me`), merged by
  URL: one query with both took 5.5 s, two concurrent calls 2.2 s. Sizes and mergeability stay out of it, since
  asking for them made GitHub time out (502 after 10 s); one aliased query reads them afterwards for the rows on
  screen (30 rows: 1.5 s, 1 point). Measured 2026-12-01.
- One pull request is one `gh api graphql` query (about 1.5 s, 1 point): the last 100 commits and timeline items and
  the head commit's first 100 checks. The diff is `gh api repos/<owner>/<name>/pulls/<n>/files`, 100 files a page, up
  to 1,000 files or 4 MB, rebuilt into one git-style patch.
- The Host keeps a list 30 s, a detail and a diff 60 s and sizes 5 minutes, so the page, a thread view and an agent
  asking for the same pull request share one call. **Refresh** reads again. Failures are not kept.
- `gh` missing or signed out shows the install or `gh auth login` recovery instead of an error; a rate limit, a GitHub
  timeout or a missing pull request each name what to do next. When one of the two searches fails, the rows of the
  other stay and a banner says which failed.
- Each `gh` run is one `pull request viewer gh <operation>` span under its read's span (`pull request viewer inbox`,
  `… detail`, `… files`, `… stats`, `… branch`, `… auto-link`), with identities and counts only.

## Scope

The plugin is written against the DSH and dshx APIs and reads GitHub only through `gh`. Write actions on GitHub (merge,
review, comments, labels), stacked pull requests, viewed-file sync and saved views are not part of it.

## Verification

From the repository root:

```bash
pnpm --dir plugins/@dshfiles/pull-request-viewer typecheck
pnpm --dir plugins/@dshfiles/pull-request-viewer test
pnpm --dir plugins/@dshfiles/pull-request-viewer lint
pnpm exec turbo run build --filter=@dshfiles/pull-request-viewer
node plugins/@dshfiles/pull-request-viewer/scripts/host-import-check.mjs
pnpm check:e2e pull-request-viewer
```

The unit tests replay answers captured from public `cli/cli` pull requests through a shell-script `gh` on `PATH`
(`PRV_CAPTURE=1 pnpm --dir plugins/@dshfiles/pull-request-viewer exec vitest run tests/capture-fixtures.test.ts`
refreshes them, naming the signed-in account `octocat`). The browser journey
`tooling/dshx/e2e/features/pull-request-viewer.feature` opens the page, a pull request's Summary and Code, links a
thread to its branch's pull request against the same stub, and starts a thread on the pull request's branch with real
jj-integration and the session controller, from a jj clone whose `origin` reads as github.com/cli/cli while `insteadOf`
fetches from a local bare remote.
