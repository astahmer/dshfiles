/**
 * Which registered projects can start a thread on a pull request's branch, and how: the pure rules behind "Start
 * thread". A project qualifies when one of its remotes points at the GitHub repository the pull request's head branch
 * lives in (the base repository, or the fork for a pull request from one). The workspace then starts from that remote's
 * copy of the branch: `<branch>@<remote>` for jj, which fetches it itself, `<remote>/<branch>` for git, fetched first.
 */
import type { CheckoutTarget } from './model.js'

export interface ProjectRemote {
  readonly name: string
  /** `owner/name` of a GitHub remote; null for any other host. */
  readonly repo: string | null
}

export interface CheckoutPullRequest {
  readonly url: string
  readonly repo: string
  readonly number: number
  readonly title: string
  readonly headRefName: string
  readonly baseRefName: string
  /** The fork the head branch lives in; null when it is the base repository. */
  readonly headRepo: string | null
}

/** A remote URL GitHub serves: https (userinfo allowed), ssh `git@github.com:`, `ssh://` or `git://`. */
const GITHUB_REMOTE =
  /^(?:(?:https?|git|ssh|git\+ssh):\/\/(?:[^@/]+@)?github\.com(?::\d+)?\/|(?:[^@/\s]+@)?github\.com:)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/u

/** A branch name both jj and git take as one token and never as an option or a revset. */
const BRANCH_NAME = /^(?![-/.])(?!.*\.\.)(?!.*\/\/)(?!.*[/.]$)[A-Za-z0-9._/-]{1,200}$/u

/** A remote name that cannot read as an option or carry shell or refspec syntax. */
const REMOTE_NAME = /^(?!-)[A-Za-z0-9._-]{1,100}$/u

const sameRepo = (left: string, right: string): boolean => left.toLowerCase() === right.toLowerCase()

export class CheckoutModel {
  /** `owner/name` of a github.com remote URL, or null. */
  static githubRepo(url: string): string | null {
    const match = GITHUB_REMOTE.exec(url.trim())
    if (match === null) return null
    const [, owner, name] = match
    return owner === undefined || name === undefined ? null : `${owner}/${name}`
  }

  /** `git config --get-regexp '^remote\..*\.url$'`: one `remote.<name>.url <url>` per line, as configured (no insteadOf). */
  static remotesFromGitConfig(stdout: string): readonly ProjectRemote[] {
    return stdout.split('\n').flatMap(line => {
      const match = /^remote\.(.+)\.url\s+(\S+)\s*$/u.exec(line.trim())
      if (match === null) return []
      const [, name, url] = match
      return name === undefined || url === undefined ? [] : [{ name, repo: CheckoutModel.githubRepo(url) }]
    })
  }

  /** `jj git remote list`: one `<name> <url>` per line. */
  static remotesFromJj(stdout: string): readonly ProjectRemote[] {
    return stdout.split('\n').flatMap(line => {
      const [name, url] = line.trim().split(/\s+/u)
      return name === undefined || url === undefined || name.length === 0 ? [] : [{ name, repo: CheckoutModel.githubRepo(url) }]
    })
  }

  static validBranch(name: string): boolean {
    return BRANCH_NAME.test(name)
  }

  /** The remote holding `repo`, `origin` first when several do. */
  static remoteFor(remotes: readonly ProjectRemote[], repo: string): string | null {
    const matching = remotes.filter(remote => remote.repo !== null && sameRepo(remote.repo, repo) && REMOTE_NAME.test(remote.name)).map(remote => remote.name)
    return matching.find(name => name === 'origin') ?? matching[0] ?? null
  }

  /** The revision a provider starts the workspace from. */
  static baseFor(input: { readonly vcs: string; readonly remote: string; readonly branch: string }): string {
    return input.vcs === 'jj' ? `${input.branch}@${input.remote}` : `${input.remote}/${input.branch}`
  }

  /**
   * One project's answer: available with the remote and base to start from, or unavailable with what to do. Null when
   * no remote of the project points at the pull request's repository or its fork: the project has nothing to do with it.
   */
  static target(input: {
    readonly project: { readonly projectId: string; readonly title: string; readonly path: string }
    readonly remotes: readonly ProjectRemote[]
    readonly pullRequest: CheckoutPullRequest
    /** The version-control provider claiming the project, with its system name; null when none does. */
    readonly vcs: string | null
  }): CheckoutTarget | null {
    const { project, remotes, pullRequest } = input
    const headRepo = pullRequest.headRepo ?? pullRequest.repo
    const headRemote = CheckoutModel.remoteFor(remotes, headRepo)
    const baseRemote = CheckoutModel.remoteFor(remotes, pullRequest.repo)
    if (headRemote === null && baseRemote === null) return null
    const row = { projectId: project.projectId, title: project.title, path: project.path, vcs: input.vcs ?? 'none' }
    const unavailable = (reason: string): CheckoutTarget => ({ ...row, remote: headRemote ?? baseRemote, base: null, available: false, reason })
    if (headRemote === null)
      return unavailable(
        `The branch lives in the fork ${headRepo}, which ${project.title} has no remote for. Add it (\`git remote add ${headRepo.split('/')[0] ?? 'fork'} https://github.com/${headRepo}.git\`, or \`jj git remote add\` in a jj repository), then try again.`,
      )
    if (!CheckoutModel.validBranch(pullRequest.headRefName))
      return unavailable(
        `The branch name ${pullRequest.headRefName} cannot be checked out safely here; use \`gh pr checkout ${String(pullRequest.number)}\` in a terminal.`,
      )
    if (input.vcs === null)
      return unavailable(
        `No plugin creates workspaces for ${project.path}: turn on Jujutsu (jj-integration) for a jj repository, or git-worktrees for a git repository, then try again.`,
      )
    return {
      ...row,
      remote: headRemote,
      base: CheckoutModel.baseFor({ vcs: input.vcs, remote: headRemote, branch: pullRequest.headRefName }),
      available: true,
      reason: null,
    }
  }

  /** Projects first that can start, then by title. */
  static sort(targets: readonly CheckoutTarget[]): readonly CheckoutTarget[] {
    return [...targets].sort((left, right) => Number(right.available) - Number(left.available) || left.title.localeCompare(right.title))
  }

  static title(pullRequest: CheckoutPullRequest): string {
    const title = `#${String(pullRequest.number)} ${pullRequest.title}`.trim()
    return title.length > 200 ? `${title.slice(0, 199)}…` : title
  }

  /** What the thread's agent reads in every request: which pull request it works on and how its work reaches it. */
  static instruction(input: { readonly pullRequest: CheckoutPullRequest; readonly vcs: string; readonly remote: string; readonly base: string }): string {
    const { pullRequest, remote } = input
    const branch = pullRequest.headRefName
    const head = `This thread works on GitHub pull request ${pullRequest.url} (${pullRequest.repo}#${String(pullRequest.number)}: ${branch} into ${pullRequest.baseRefName}). Its workspace started from ${input.base}.`
    const push =
      input.vcs === 'jj'
        ? `To update the pull request, describe the change, then run \`jj bookmark track ${branch}@${remote}\` once, \`jj bookmark set ${branch} -r <revision>\` and \`jj git push --remote ${remote} --bookmark ${branch}\`.`
        : `The worktree has its own local branch. To update the pull request, commit, then run \`git push ${remote} HEAD:${branch}\`.`
    // jj-integration offers Land for any thread workspace with revisions above the main branch, the pull request's included.
    const land = 'Do not land or integrate this workspace into the main branch: its changes reach the project through the pull request.'
    return `${head} ${push} Push only when the user asks. ${land} Read the pull request with pull_request_view and its diff with pull_request_files.`
  }
}
