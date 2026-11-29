import { useState } from 'react'
import type { ApiClient } from '@dshfiles/dshx/api'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { Input } from '@dshfiles/plugin-ui/components/ui/input'
import { Alert, AlertDescription } from '@dshfiles/plugin-ui/components/ui/alert'
import { errorMessage, useQuery } from '@dshfiles/plugin-ui/query'
import { deliveryTimelineApi } from './api.js'

export function TimelinePanel({ api, openThread }: { readonly api: ApiClient<typeof deliveryTimelineApi.methods>; readonly openThread: (id: string) => void }) {
  const [draft, setDraft] = useState('')
  const [repository, setRepository] = useState('')
  const valid = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(draft) && draft.length <= 200
  const query = useQuery({
    queryKey: ['delivery-timeline', repository],
    enabled: repository !== '',
    queryFn: ({ signal }) => api.snapshot({ repository }, { signal }),
    refetchInterval: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  })
  const data = query.data
  return (
    <section className="dshx-root dshx:@container dshx:min-w-0 dshx:h-full dshx:overflow-auto dshx:p-4 dshx:space-y-4">
      <header>
        <h1 className="dshx:text-xl dshx:font-semibold">Delivery timeline</h1>
        <p className="dshx:text-muted-foreground">Open GitHub PRs and recent Actions runs. Read-only; no deployment or ETA inference.</p>
      </header>
      <form
        className="dshx:flex dshx:flex-wrap dshx:gap-2"
        onSubmit={event => {
          event.preventDefault()
          if (valid) {
            if (repository === draft) void query.refetch()
            else setRepository(draft)
          }
        }}
      >
        <label className="dshx:min-w-0 dshx:flex-1">
          GitHub owner/repository
          <Input value={draft} placeholder="owner/repository" onChange={event => setDraft(event.target.value.trim())} className="dshx:min-h-11" />
        </label>
        <Button type="submit" disabled={!valid || query.isFetching} className="dshx:min-h-11 dshx:self-end">
          {query.isFetching ? 'Reading…' : 'Read repository'}
        </Button>
      </form>
      {repository === '' && (
        <p>Enter an explicit repository. Authenticate gh on the Host first. Link threads through Pull requests to show their activity here.</p>
      )}
      {query.error && (
        <Alert variant="destructive">
          <AlertDescription>
            {errorMessage(query.error, 'Timeline unavailable. Check gh authentication and repository access on the Host, then retry.')}
          </AlertDescription>
        </Alert>
      )}
      {data && (
        <>
          <p role="status">
            {data.repository} · Last GitHub read {data.githubAt === null ? 'unavailable' : new Date(data.githubAt).toLocaleTimeString()} ·{' '}
            {query.isFetching ? 'Refreshing' : query.isError ? 'Stale: latest refresh failed' : 'Refreshes every minute while open'}
          </p>
          {data.warnings.map(warning => (
            <Alert key={warning}>
              <AlertDescription>{warning}</AlertDescription>
            </Alert>
          ))}
          {data.limited && (
            <Alert>
              <AlertDescription>
                Bounded view: newest 30 open PRs and 100 recent repository runs. Older runs may be absent; missing checks do not mean success.
              </AlertDescription>
            </Alert>
          )}
          {data.rows.length === 0 && <p>No open PRs returned.</p>}
          <ol className="dshx:space-y-3" aria-label="Pull request timeline">
            {data.rows.map(row => (
              <li key={row.url} className="dshx:min-w-0 dshx:rounded-lg dshx:border dshx:p-3 dshx:space-y-2">
                <a href={row.url} target="_blank" rel="noreferrer" className="dshx:block dshx:break-words dshx:font-medium">
                  #{row.number} {row.title}
                  {row.draft ? ' · Draft' : ''}
                </a>
                <p className="dshx:text-sm dshx:text-muted-foreground">
                  Opened {new Date(row.createdAt).toLocaleString()} · Head {row.sha.slice(0, 8)}
                </p>
                {row.attention === 'unattended-failure' && (
                  <Alert variant="destructive">
                    <AlertDescription>
                      Latest-head Actions failure · no explicitly linked DSH thread is running. This does not rule out external agents.
                    </AlertDescription>
                  </Alert>
                )}
                {row.attention === 'activity-unknown' && (
                  <Alert>
                    <AlertDescription>
                      Latest-head Actions failure · linked thread activity is unknown. Refresh or open the thread to investigate.
                    </AlertDescription>
                  </Alert>
                )}
                <div className="dshx:flex dshx:flex-wrap dshx:gap-2">
                  {row.threads.map(thread => (
                    <Button key={thread.sessionId} variant="outline" className="dshx:min-h-11 dshx:max-w-full" onClick={() => openThread(thread.sessionId)}>
                      <span className="dshx:truncate">
                        {thread.title} · {thread.running === null ? 'unknown' : thread.running ? 'running' : 'idle'}
                      </span>
                    </Button>
                  ))}
                  {row.threads.length === 0 && <span>No explicit DSH links</span>}
                </div>
                <ol aria-label={`Actions history for PR ${row.number}`} className="dshx:space-y-1">
                  {row.checks.map(check => (
                    <li key={check.id} className="dshx:min-w-0 dshx:border-l-2 dshx:pl-3">
                      <a href={check.url} target="_blank" rel="noreferrer" className="dshx:break-words">
                        {check.name} · {check.conclusion ?? check.status}
                      </a>
                      <p className="dshx:text-xs dshx:text-muted-foreground">
                        {new Date(check.startedAt).toLocaleString()} →{' '}
                        {check.status === 'completed' ? new Date(check.updatedAt).toLocaleString() : 'in progress'} · {check.sha.slice(0, 8)}
                        {check.sha !== row.sha ? ' · different SHA' : ''}
                        {check.attempt > 1 ? ` · attempt ${check.attempt}` : ''}
                      </p>
                    </li>
                  ))}
                </ol>
                {row.checks.length === 0 && <p>No matching Actions runs in this bounded read. Other check providers are not included.</p>}
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  )
}
