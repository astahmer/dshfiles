/**
 * The viewer's Host data through TanStack Query: one key per read, `refresh` reads GitHub again instead of the Host's
 * short cache, and link mutations invalidate every view that shows links.
 */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@dshfiles/plugin-ui/query'
import { useCallback, useMemo, useState } from 'react'
import { STATS_MAX_URLS, type InboxInput, type PullRequestStats, type StartThreadInput } from './model.js'
import { useViewerServices, type ThreadLink } from './services.js'

export const viewerKeys = {
  all: ['pull-request-viewer'] as const,
  inbox: (input: InboxInput) =>
    ['pull-request-viewer', 'inbox', input.state ?? 'open', input.involvement ?? 'all', input.repo ?? '', input.query ?? ''] as const,
  stats: (urls: readonly string[]) => ['pull-request-viewer', 'stats', ...urls] as const,
  detail: (url: string) => ['pull-request-viewer', 'detail', url] as const,
  files: (url: string) => ['pull-request-viewer', 'files', url] as const,
  branch: (cwd: string) => ['pull-request-viewer', 'branch', cwd] as const,
  checkoutTargets: (url: string) => ['pull-request-viewer', 'checkout-targets', url] as const,
  links: ['pull-request-viewer', 'links'] as const,
  threadLinks: (sessionId: string) => ['pull-request-viewer', 'links', 'thread', sessionId] as const,
  allLinks: ['pull-request-viewer', 'links', 'all'] as const,
}

/** The list, kept on screen while a new filter reads; `refreshMinutes` 0 reads only on demand. */
export const useInbox = (input: InboxInput, refreshMinutes: number) => {
  const services = useViewerServices()
  const client = useQueryClient()
  const query = useQuery({
    queryKey: viewerKeys.inbox(input),
    queryFn: ({ signal }) => services.inbox(input, signal),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    refetchInterval: refreshMinutes > 0 ? refreshMinutes * 60_000 : false,
  })
  const [refreshing, setRefreshing] = useState(false)
  const refresh = useCallback(async () => {
    setRefreshing(true)
    try {
      client.setQueryData(viewerKeys.inbox(input), await services.inbox({ ...input, refresh: true }))
    } finally {
      setRefreshing(false)
    }
  }, [client, input, services])
  return { query, refresh, refreshing }
}

/** Sizes and mergeability of the listed rows, read in one batch of at most fifty after the list arrives. */
export const useRowStats = (urls: readonly string[]): ReadonlyMap<string, PullRequestStats> => {
  const services = useViewerServices()
  const batch = useMemo(() => urls.slice(0, STATS_MAX_URLS), [urls])
  const query = useQuery({
    queryKey: viewerKeys.stats(batch),
    queryFn: ({ signal }) => services.stats(batch, signal),
    enabled: batch.length > 0,
    staleTime: 5 * 60_000,
    placeholderData: keepPreviousData,
  })
  return useMemo(() => new Map((query.data?.stats ?? []).map(row => [row.url, row])), [query.data])
}

export const useDetail = (url: string) => {
  const services = useViewerServices()
  const client = useQueryClient()
  const query = useQuery({ queryKey: viewerKeys.detail(url), queryFn: ({ signal }) => services.detail({ url }, signal), staleTime: 30_000 })
  const [refreshing, setRefreshing] = useState(false)
  const refresh = useCallback(async () => {
    setRefreshing(true)
    try {
      const [detail] = await Promise.all([
        services.detail({ url, refresh: true }),
        client.getQueryData(viewerKeys.files(url)) === undefined
          ? Promise.resolve(undefined)
          : services.files({ url, refresh: true }).then(files => client.setQueryData(viewerKeys.files(url), files)),
      ])
      client.setQueryData(viewerKeys.detail(url), detail)
    } finally {
      setRefreshing(false)
    }
  }, [client, services, url])
  return { query, refresh, refreshing }
}

export const useFiles = (url: string, enabled: boolean) => {
  const services = useViewerServices()
  return useQuery({ queryKey: viewerKeys.files(url), queryFn: ({ signal }) => services.files({ url }, signal), enabled, staleTime: 60_000 })
}

export const useBranchPullRequest = (cwd: string | undefined, enabled: boolean) => {
  const services = useViewerServices()
  return useQuery({
    queryKey: viewerKeys.branch(cwd ?? ''),
    queryFn: ({ signal }) => services.branch(cwd ?? '', signal),
    enabled: enabled && cwd !== undefined && cwd.length > 0,
    staleTime: 60_000,
    retry: false,
  })
}

export const useThreadLinks = (sessionId: string) => {
  const services = useViewerServices()
  return useQuery({
    queryKey: viewerKeys.threadLinks(sessionId),
    queryFn: ({ signal }) => services.links?.forThread(sessionId, signal) ?? Promise.resolve([]),
    enabled: services.links !== undefined,
    staleTime: 15_000,
  })
}

/** The threads that link one pull request, from every link the pull-requests plugin keeps. */
export const useLinkedThreads = (url: string) => {
  const services = useViewerServices()
  const query = useQuery({
    queryKey: viewerKeys.allLinks,
    queryFn: ({ signal }) => services.links?.all(signal) ?? Promise.resolve([]),
    enabled: services.links !== undefined,
    staleTime: 15_000,
  })
  const links = useMemo((): readonly ThreadLink[] => (query.data ?? []).filter(link => link.url === url), [query.data, url])
  return { query, links }
}

type LinkInput = { readonly sessionId: string; readonly url: string } | { readonly sessionId: string; readonly number: number; readonly cwd: string }

export const useLinkMutations = () => {
  const services = useViewerServices()
  const client = useQueryClient()
  const invalidate = () => client.invalidateQueries({ queryKey: viewerKeys.links })
  const link = useMutation({
    mutationFn: async (input: LinkInput) => {
      if (services.links === undefined)
        throw new Error(
          'Linking needs the plugin that links GitHub pull requests to threads, and this profile does not load it. Turn it on in Settings › Plugins, then reload.',
        )
      return services.links.link(input)
    },
    onSuccess: invalidate,
  })
  const unlink = useMutation({
    mutationFn: async (input: { readonly sessionId: string; readonly url: string }) => {
      if (services.links === undefined)
        throw new Error(
          'Unlinking needs the plugin that links GitHub pull requests to threads, and this profile does not load it. Turn it on in Settings › Plugins, then reload.',
        )
      await services.links.unlink(input)
    },
    onSuccess: invalidate,
  })
  return { link, unlink }
}

/** The projects Start thread offers, read when its menu opens. */
export const useCheckoutTargets = (url: string, enabled: boolean) => {
  const services = useViewerServices()
  return useQuery({
    queryKey: viewerKeys.checkoutTargets(url),
    queryFn: ({ signal }) => services.checkoutTargets(url, signal),
    enabled,
    staleTime: 30_000,
    retry: false,
  })
}

/** Start a thread on the pull request's branch, then open it; the new link shows wherever links are listed. */
export const useStartThread = () => {
  const services = useViewerServices()
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: StartThreadInput) => services.startThread(input),
    onSuccess: output => {
      void client.invalidateQueries({ queryKey: viewerKeys.links })
      services.openThread(output.sessionId)
    },
  })
}
