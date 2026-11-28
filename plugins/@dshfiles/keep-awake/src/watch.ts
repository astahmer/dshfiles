import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-jobs'
import type { HostContext } from '@dshfiles/dshx/effect'

/** What the Host runs right now, in the two shapes that keep a machine awake. */
export interface RuntimeSnapshot {
  readonly agents: readonly { readonly id: string; readonly status: string }[]
  readonly jobs: readonly { readonly id: string; readonly status: string }[]
}

export class RuntimeWatch {
  /** A subagent is an Agent, so running Agents cover turns and subagents alike; jobs are listed per owner. */
  static readonly activeReasons = (snapshot: RuntimeSnapshot): readonly string[] => {
    const reasons = new Set<string>()
    for (const agent of snapshot.agents) if (agent.status === 'running') reasons.add('turn:' + agent.id)
    for (const job of snapshot.jobs) if (job.status === 'running' || job.status === 'stopping') reasons.add('job:' + job.id)
    return [...reasons]
  }

  /** The reasons to settle on: none at all while the setting is off. */
  static readonly settleReasons = (input: { readonly enabled: boolean; readonly snapshot: RuntimeSnapshot }): readonly string[] =>
    input.enabled ? RuntimeWatch.activeReasons(input.snapshot) : []

  /** Read the Host's agent registry and job registry; a Host without either reports nothing running. */
  static readonly read = (host: HostContext['Service']): RuntimeSnapshot => {
    const agents = host.ctx.get('agents')?.list() ?? []
    const jobs = host.ctx.get('jobs')
    const listed = jobs === undefined ? [] : [...agents.flatMap(agent => jobs.list(agent.id)), ...jobs.list()]
    return {
      agents: agents.map(agent => ({ id: String(agent.id), status: agent.status })),
      jobs: listed.map(job => ({ id: String(job.id), status: job.status })),
    }
  }
}
