/**
 * The open pull request a folder works on: the bookmark nearest the
 * working copy above trunk (jj), else the checked-out branch (git), then `gh pr list --head <name> --state open`.
 */
import { Git } from '@dshfiles/git-cli'
import { Jj } from '@dshfiles/jj-cli'
import { Context, Effect, Layer, Option, Schema } from 'effect'
import { Gh, GhFailed } from './gh.js'
import { branchPullRequestSchema, type BranchOutput } from './model.js'

/** Names that are a repository's trunk, never a pull request's head. */
const TRUNK_NAMES: ReadonlySet<string> = new Set(['main', 'master', 'trunk', 'develop', 'HEAD'])
const JJ_BOOKMARKS = ['log', '-r', 'heads((::@ ~ ::trunk()) & bookmarks())', '--no-graph', '-T', 'local_bookmarks.map(|b| b.name()).join("\\n") ++ "\\n"']
const decodeList = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(branchPullRequestSchema)))

export class BranchModel {
  /** The first bookmark or branch name that is not a trunk name. */
  static headOf(stdout: string): string | null {
    return (
      stdout
        .split('\n')
        .map(line => line.trim().replace(/\*$/u, ''))
        .find(name => name.length > 0 && !TRUNK_NAMES.has(name)) ?? null
    )
  }

  static note(vcs: BranchOutput['vcs'], branch: string | null): string {
    if (vcs === 'none') return 'This folder is not a jj or git repository, so it has no branch pull request.'
    if (branch === null)
      return vcs === 'jj'
        ? 'No bookmark sits above trunk here. Create a pull request from this thread, or link one by URL.'
        : 'This checkout is on its default branch or a detached HEAD. Check out the pull request branch, or link one by URL.'
    return `No open pull request uses ${branch}. Push it and open one, or link a pull request by URL.`
  }
}

export class BranchPullRequests extends Context.Service<BranchPullRequests, { readonly find: (cwd: string) => Effect.Effect<BranchOutput, GhFailed> }>()(
  '@dshfiles/pull-request-viewer/BranchPullRequests',
) {
  static readonly make = Effect.gen(function* () {
    const jj = yield* Jj
    const git = yield* Git
    const gh = yield* Gh

    /** The VCS and head name of a folder; a failed jj or git run means that VCS is not there. */
    const headOf = (cwd: string) =>
      Effect.gen(function* () {
        const jjRun = yield* jj.run({ args: JJ_BOOKMARKS, cwd }).pipe(Effect.option)
        if (Option.isSome(jjRun) && jjRun.value.exitCode === 0) return { vcs: 'jj' as const, branch: BranchModel.headOf(jjRun.value.stdout) }
        const gitRun = yield* git.run({ args: ['symbolic-ref', '--short', '-q', 'HEAD'], cwd }).pipe(Effect.option)
        if (Option.isNone(gitRun)) return { vcs: 'none' as const, branch: null }
        if (gitRun.value.exitCode === 0) return { vcs: 'git' as const, branch: BranchModel.headOf(gitRun.value.stdout) }
        // Exit 1: a git repository on a detached HEAD; anything else: not a repository.
        return gitRun.value.exitCode === 1 ? { vcs: 'git' as const, branch: null } : { vcs: 'none' as const, branch: null }
      })

    const find = Effect.fn('pull request viewer branch')(function* (cwd: string) {
      const head = yield* headOf(cwd)
      yield* Effect.annotateCurrentSpan({ 'vcs.kind': head.vcs, 'vcs.branch.found': head.branch !== null })
      if (head.branch === null) return { ...head, pullRequest: null, note: BranchModel.note(head.vcs, null) } satisfies BranchOutput
      const output = yield* gh.run({
        operation: 'branch',
        cwd,
        args: ['pr', 'list', '--head', head.branch, '--state', 'open', '--json', 'number,url,title,state,isDraft', '--limit', '5'],
      })
      const pullRequest = Option.getOrUndefined(decodeList(output.stdout))?.[0] ?? null
      return { ...head, pullRequest, note: pullRequest === null ? BranchModel.note(head.vcs, head.branch) : null } satisfies BranchOutput
    })

    return BranchPullRequests.of({ find })
  })

  static readonly layer = Layer.effect(BranchPullRequests, BranchPullRequests.make)
}
