/**
 * What other plugins show about an agent's background activity on the Agents page. Published as the
 * `@dshfiles/agents/agent-activity` dshx module, so a provider (MCP events: standing subscriptions) imports this token
 * and none of the Agents runtime. The page renders each source's badge beside an agent's name and its panel as a tab of
 * the agent's detail; with no source registered it shows neither.
 */
import { defineRegistry } from '@dshfiles/dshx/client'
import type { ComponentType } from 'react'

export interface AgentActivitySource {
  /** Stable id; also the detail tab's value. */
  readonly id: string
  /** The detail tab's label, sentence case ("Events"). */
  readonly label: string
  /** A small marker for one agent (list row and detail header); renders nothing when the agent has no such activity. */
  readonly Badge: ComponentType<{ readonly handle: string }>
  /** The detail tab: what runs for the agent, with controls to stop it. */
  readonly Panel: ComponentType<{ readonly handle: string; readonly openThread: (sessionId: string) => void }>
}

export const AgentActivitySources = defineRegistry<AgentActivitySource>('@dshfiles/agents.activity-source')
