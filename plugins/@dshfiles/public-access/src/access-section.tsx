import { useApi } from '@dshfiles/dshx/client'
import { Badge } from '@dshfiles/plugin-ui/components/ui/badge'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { useCopyFeedback } from '@dshfiles/plugin-ui/hooks/copy-feedback'
import { errorMessage, useMutation, useQuery, useQueryClient } from '@dshfiles/plugin-ui/query'
import { Schema } from 'effect'
import { type PublicAccessStatus, publicAccessApi, statusSchema } from './api.js'

const statusKey = ['public-access', 'status'] as const

const PROVIDER_LABEL = {
  off: 'Off',
  'cloudflare-quick': 'Cloudflare quick tunnel',
  'cloudflare-named': 'Cloudflare named tunnel',
  'tailscale-funnel': 'Tailscale Funnel',
  'tailscale-serve': 'Tailscale Serve (tailnet only)',
  manual: 'Manual URL',
} satisfies Readonly<Record<string, string>>

const labelOf = (provider: string): string => Object.entries(PROVIDER_LABEL).find(([id]) => id === provider)?.[1] ?? provider

const CopyUrl = (props: { readonly value: string }): JSX.Element => {
  const { copied, copy } = useCopyFeedback()
  return (
    <div className="dshx:flex dshx:min-w-0 dshx:items-start dshx:gap-2">
      <code className="dshx:min-w-0 dshx:flex-1 dshx:break-all dshx:rounded-md dshx:bg-muted dshx:px-2 dshx:py-1.5 dshx:text-xs">{props.value}</code>
      <Button type="button" size="sm" variant="outline" aria-label="Copy public URL" onClick={() => void copy(props.value)}>
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  )
}

const StatusCard = (props: { readonly status: PublicAccessStatus }): JSX.Element => {
  const api = useApi(publicAccessApi)
  const queryClient = useQueryClient()
  const restart = useMutation({
    mutationFn: async () => Schema.decodeUnknownSync(statusSchema)(await api.restart({ confirm: true })),
    onSuccess: status => queryClient.setQueryData(statusKey, status),
  })
  const { status } = props
  const good = status.state === 'ready' || status.state === 'off'
  return (
    <section
      aria-label="Public access status"
      className="dshx:flex dshx:min-w-0 dshx:flex-col dshx:gap-3 dshx:rounded-xl dshx:border dshx:border-border dshx:p-4"
    >
      <div className="dshx:flex dshx:min-w-0 dshx:items-center dshx:justify-between dshx:gap-3">
        <div className="dshx:flex dshx:min-w-0 dshx:items-center dshx:gap-2">
          <h3 className="dshx:m-0 dshx:text-sm dshx:font-medium">{labelOf(status.provider)}</h3>
          <Badge variant={good ? 'secondary' : 'destructive'}>{status.state}</Badge>
        </div>
        {status.provider === 'off' ? null : (
          <Button type="button" size="sm" variant="outline" disabled={restart.isPending} onClick={() => restart.mutate()}>
            Restart
          </Button>
        )}
      </div>
      {status.publicUrl === null ? null : <CopyUrl value={status.publicUrl} />}
      {status.message === null ? null : (
        <p role={good ? 'status' : 'alert'} className="dshx:m-0 dshx:text-xs dshx:text-muted-foreground">
          {status.message}
        </p>
      )}
      <p className="dshx:m-0 dshx:text-xs dshx:text-muted-foreground">
        {`Router ${status.router.state}${status.router.port === null ? '' : ` on 127.0.0.1:${String(status.router.port)}`}. Published: ${
          status.routes.length === 0 ? 'nothing yet' : status.routes.map(route => route.prefix).join(', ')
        }. Nothing else of DSH is reachable through it.`}
      </p>
      {status.router.message === null ? null : (
        <p role="alert" className="dshx:m-0 dshx:text-xs dshx:text-destructive">
          {status.router.message}
        </p>
      )}
      {restart.error === null ? null : (
        <p role="alert" className="dshx:m-0 dshx:text-xs dshx:text-destructive">
          {errorMessage(restart.error, 'The restart did not reach the Host; retry.')}
        </p>
      )}
    </section>
  )
}

export const AccessSection = (): JSX.Element => {
  const api = useApi(publicAccessApi)
  const query = useQuery({
    queryKey: statusKey,
    retry: false,
    refetchInterval: 5_000,
    queryFn: async ({ signal }) => Schema.decodeUnknownSync(statusSchema)(await api.status({}, { signal })),
  })
  return (
    <section className="dshx-root dshx:@container dshx:flex dshx:min-w-0 dshx:max-w-2xl dshx:flex-col dshx:gap-4">
      <h2 className="dshx:m-0 dshx:text-lg dshx:font-semibold">Public access</h2>
      <p className="dshx:m-0 dshx:text-sm dshx:text-muted-foreground">
        Publish the routes plugins register — such as MCP events webhooks — through a Cloudflare tunnel, Tailscale, or a URL you run yourself. Pick the provider
        in the settings below.
      </p>
      {query.isPending ? (
        <p role="status" className="dshx:m-0 dshx:text-sm dshx:text-muted-foreground">
          Loading…
        </p>
      ) : null}
      {query.isError ? (
        <div role="alert" className="dshx:flex dshx:flex-col dshx:items-start dshx:gap-2 dshx:text-sm dshx:text-muted-foreground">
          <p className="dshx:m-0">The Public access Host plugin is not running. Restart DSH after installing it, then retry.</p>
          <Button type="button" size="sm" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>
            Retry
          </Button>
        </div>
      ) : null}
      {query.data === undefined ? null : <StatusCard status={query.data} />}
    </section>
  )
}
