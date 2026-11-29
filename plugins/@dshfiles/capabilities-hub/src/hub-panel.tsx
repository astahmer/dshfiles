import { writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives'
import { dshxRegistryApi, isApiOwnerMissing } from '@dshfiles/dshx/api'
import { useApi } from '@dshfiles/dshx/client'
import { decodeSnapshot, mcpServersApi } from '@dshfiles/mcp-servers/api'
import { Page } from '@dshfiles/plugin-ui/components/page'
import { Badge } from '@dshfiles/plugin-ui/components/ui/badge'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { CopyIcon, ExternalLinkIcon, PuzzleIcon, ServerIcon, SparklesIcon } from '@dshfiles/plugin-ui/icons'
import { useQuery } from '@dshfiles/plugin-ui/query'
import { useState, type ReactNode } from 'react'
import { CapabilitiesHub, pluginCountLabel, type HubSection, type HubSectionId, type PluginCount, type SkillGroup } from './hub-model.js'
import { pluginCounts, settingsShellApi } from '@dshfiles/settings-shell/plugin-counts'
import { LayoutGridIcon } from '@dshfiles/plugin-ui/icons'

export type { PluginCount } from './hub-model.js'

const QUERY_ROOT = ['capabilities-hub'] as const

export interface CapabilitiesHubPanelProps {
  /** Whether a manager page is registered in this composition; an absent owner keeps its card but names the fix. */
  readonly hasPanel: (panelId: string) => boolean
  readonly openPanel: (panelId: string) => void
  /** The Loader rows the installed packages register: shown as parts, after the plugin count, never as plugins. */
  readonly countParts: () => Promise<Omit<PluginCount, 'unit'>>
}

const ICONS = { skills: SparklesIcon, mcp: ServerIcon, plugins: PuzzleIcon } as const satisfies Record<HubSectionId, typeof SparklesIcon>
const GROUP_LABEL = { project: 'project', user: 'your home', plugin: 'plugins', other: 'other' } as const satisfies Record<SkillGroup, string>

/**
 * A section's count line. Unknown is not empty (DESIGN.md › Connection, loading and errors): until its list has loaded
 * the line says Counting…, never a 0 from an absent list; `children` is only called with the loaded list.
 */
const Status = <Data,>(props: {
  readonly data: Data | undefined
  readonly error: unknown
  readonly ownerName: string
  readonly children: (data: Data) => ReactNode
}): ReactNode => {
  if (props.error !== null && props.error !== undefined)
    return (
      <span className="dshx:text-xs dshx:text-muted-foreground">
        {props.error instanceof Error && isApiOwnerMissing(props.error)
          ? `Counts need ${props.ownerName}. Enable it in Plugins, then restart DSH.`
          : 'Could not read the count. Open the manager to see it.'}
      </span>
    )
  if (props.data === undefined) return <span className="dshx:text-xs dshx:text-muted-foreground">Counting…</span>
  return <span className="dshx:text-xs dshx:text-muted-foreground">{props.children(props.data)}</span>
}

const SectionCard = (props: {
  readonly section: HubSection
  readonly status: ReactNode
  readonly available: boolean
  readonly onOpen: () => void
  readonly children?: ReactNode
}): ReactNode => {
  const { section } = props
  const Icon = ICONS[section.id]
  return (
    <section aria-labelledby={`capabilities-hub-${section.id}`} className="dshx:flex dshx:flex-col dshx:gap-3 dshx:p-4" data-hub-section={section.id}>
      <div className="dshx:flex dshx:flex-wrap dshx:items-start dshx:justify-between dshx:gap-3">
        <div className="dshx:flex dshx:min-w-0 dshx:items-start dshx:gap-3">
          <Icon aria-hidden className="dshx:mt-0.5 dshx:size-5 dshx:shrink-0 dshx:text-muted-foreground" />
          <div className="dshx:min-w-0">
            <h2 className="dshx:text-base dshx:font-semibold" id={`capabilities-hub-${section.id}`}>
              {section.label}
            </h2>
            <p className="dshx:text-sm dshx:text-muted-foreground">{section.summary}</p>
            {props.status}
          </div>
        </div>
        <Button className="dshx:shrink" disabled={!props.available} onClick={props.onOpen} size="sm" variant="outline">
          Open {section.manager.label}
        </Button>
      </div>
      <div className="dshx:flex dshx:flex-wrap dshx:items-center dshx:gap-2 dshx:text-xs" data-trust={section.trust}>
        {/* What the kind grants, in words. Not a status: nothing is wrong on a healthy install, so the chip has no colour. */}
        <Badge variant="muted">{section.trustLabel}</Badge>
        <span className="dshx:min-w-0 dshx:text-muted-foreground">{section.trustDetail}</span>
      </div>
      {props.available ? null : (
        <p className="dshx:text-xs dshx:text-warning">
          {section.manager.label} is not loaded in this profile. Add {section.manager.owner} to the profile and restart DSH to manage{' '}
          {section.label.toLowerCase()} here.
        </p>
      )}
      {props.children}
    </section>
  )
}

const SkillsShBlock = (): ReactNode => {
  const guidance = CapabilitiesHub.skillsSh
  const [copied, setCopied] = useState(false)
  return (
    <div className="dshx:flex dshx:flex-col dshx:gap-2" data-skills-sh>
      <div className="dshx:flex dshx:flex-wrap dshx:items-center dshx:justify-between dshx:gap-2">
        <span className="dshx:text-sm dshx:font-medium">Find more on skills.sh</span>
        <Button asChild size="sm" variant="ghost">
          <a href={guidance.url} rel="noopener noreferrer" target="_blank">
            <ExternalLinkIcon /> Open skills.sh
          </a>
        </Button>
      </div>
      <p className="dshx:text-xs dshx:text-muted-foreground">{guidance.inAppSearchReason}</p>
      <div className="dshx:flex dshx:min-w-0 dshx:items-center dshx:gap-2">
        <code className="dshx:min-w-0 dshx:flex-1 dshx:overflow-x-auto dshx:rounded dshx:bg-muted dshx:px-2 dshx:py-1 dshx:font-mono dshx:text-xs dshx:whitespace-nowrap">
          {guidance.command}
        </code>
        <Button
          aria-label="Copy install command"
          onClick={() => {
            void writeClipboard(guidance.command).then(() => setCopied(true))
          }}
          size="sm"
          variant="outline"
        >
          <CopyIcon /> {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <p className="dshx:text-xs dshx:text-muted-foreground">
        Telemetry is off in this command (DISABLE_TELEMETRY=1) and the CLI version is pinned to {guidance.cliVersion}. DSH never runs it for you.
      </p>
    </div>
  )
}

const skillLine = (list: readonly Parameters<typeof CapabilitiesHub.skillCounts>[0][number][]): string =>
  `${String(list.length)} installed: ${CapabilitiesHub.skillCounts(list)
    .map(count => `${String(count.count)} ${GROUP_LABEL[count.group]}`)
    .join(', ')}`

export const CapabilitiesHubPanel = (props: CapabilitiesHubPanelProps): ReactNode => {
  const registry = useApi(dshxRegistryApi)
  const mcp = useApi(mcpServersApi)
  const skills = useQuery({
    queryKey: [...QUERY_ROOT, 'skills'],
    queryFn: async ({ signal }) => (await registry.list({}, { signal })).skills,
    retry: false,
  })
  const servers = useQuery({
    queryKey: [...QUERY_ROOT, 'mcp'],
    queryFn: async ({ signal }) => decodeSnapshot(await mcp.list(undefined, { signal })).servers,
    retry: false,
  })
  const shell = useApi(settingsShellApi)
  // Settings › Plugins' count: installed packages, each once, on when its switch is (settings-shell/plugin-counts).
  const plugins = useQuery({
    queryKey: [...QUERY_ROOT, 'plugins'],
    queryFn: async ({ signal }): Promise<PluginCount> => ({ ...pluginCounts((await shell.bundles({}, { signal })).bundles), unit: 'plugins' }),
    retry: false,
  })
  const parts = useQuery({ queryKey: [...QUERY_ROOT, 'parts'], queryFn: props.countParts, retry: false })

  const open = (section: HubSection) => () => props.openPanel(section.manager.panelId)

  return (
    <main aria-label="Capabilities hub" className="dshx-root dshx:h-full">
      <Page
        width="wide"
        mark={<LayoutGridIcon />}
        markTone="settings"
        scroll
        description="Skills, MCP servers and DSH plugins each have their own manager and their own risk. Open one to add, change or remove what it owns."
        heading="Capabilities hub"
      >
        {/* One list the width of the pane: three rows with hairline dividers, not three cards in a narrow column. */}
        <div className="dshx:flex dshx:flex-col dshx:divide-y dshx:divide-border dshx:rounded-lg dshx:border dshx:border-border" data-hub-list="">
          {CapabilitiesHub.sections.map(section => {
            const available = props.hasPanel(section.manager.panelId)
            if (section.id === 'skills')
              return (
                <SectionCard
                  available={available}
                  key={section.id}
                  onOpen={open(section)}
                  section={section}
                  status={
                    <Status data={skills.data} error={skills.error} ownerName="the skill registry">
                      {list => (list.length === 0 ? 'No skills found for the current folder.' : skillLine(list))}
                    </Status>
                  }
                >
                  <SkillsShBlock />
                </SectionCard>
              )
            if (section.id === 'mcp')
              return (
                <SectionCard
                  available={available}
                  key={section.id}
                  onOpen={open(section)}
                  section={section}
                  status={
                    <Status data={servers.data} error={servers.error} ownerName="the MCP servers plugin">
                      {list => `${String(list.length)} configured, ${String(list.filter(server => server.enabled).length)} enabled`}
                    </Status>
                  }
                />
              )
            return (
              <SectionCard
                available={available}
                key={section.id}
                onOpen={open(section)}
                section={section}
                status={
                  <Status data={plugins.data} error={plugins.error} ownerName="the plugin inventory">
                    {count => (
                      <>
                        {pluginCountLabel(count)}
                        {parts.data === undefined ? null : (
                          <span className="dshx:text-muted-foreground" data-hub-parts="">
                            {` · ${pluginCountLabel({ ...parts.data, unit: 'parts' })}`}
                          </span>
                        )}
                      </>
                    )}
                  </Status>
                }
              />
            )
          })}
        </div>
      </Page>
    </main>
  )
}
