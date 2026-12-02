/**
 * What the viewer's views need from the outside world, injected once by the client entry: the Host reads, the thread
 * links `@dshfiles/pull-requests` keeps, and the thread list. Views take it from context so tests pass a fake.
 */
import { createContext, useContext } from 'react'
import type {
  BranchOutput,
  CheckoutTargetsOutput,
  FilesOutput,
  InboxInput,
  InboxOutput,
  PullRequestDetail,
  StartThreadInput,
  StartThreadOutput,
  StatsOutput,
} from './model.js'

/** One thread ↔ pull request link, as `@dshfiles/pull-requests` lists it. */
export interface ThreadLink {
  readonly sessionId: string
  readonly url: string
  readonly repo: string
  readonly number: number
  readonly watching: boolean
  /** The last state the watcher saw, when it has read one. */
  readonly state: 'OPEN' | 'CLOSED' | 'MERGED' | null
}

/** A thread a pull request can be linked to. */
export interface ThreadChoice {
  readonly sessionId: string
  readonly title: string
  /** The thread's folder, for `#42` links and branch lookups. */
  readonly cwd: string | undefined
}

export interface ViewerServices {
  readonly inbox: (input: InboxInput, signal?: AbortSignal) => Promise<InboxOutput>
  readonly stats: (urls: readonly string[], signal?: AbortSignal) => Promise<StatsOutput>
  readonly detail: (input: { readonly url: string; readonly refresh?: boolean }, signal?: AbortSignal) => Promise<PullRequestDetail>
  readonly files: (input: { readonly url: string; readonly refresh?: boolean }, signal?: AbortSignal) => Promise<FilesOutput>
  readonly branch: (cwd: string, signal?: AbortSignal) => Promise<BranchOutput>
  /** The projects that can start a thread on the pull request's branch. */
  readonly checkoutTargets: (url: string, signal?: AbortSignal) => Promise<CheckoutTargetsOutput>
  /** A new thread in a new workspace of one project, at the pull request's branch. */
  readonly startThread: (input: StartThreadInput) => Promise<StartThreadOutput>
  /** Thread links; absent when `@dshfiles/pull-requests` is not loaded, and the views say so. */
  readonly links:
    | {
        readonly forThread: (sessionId: string, signal?: AbortSignal) => Promise<readonly ThreadLink[]>
        readonly all: (signal?: AbortSignal) => Promise<readonly ThreadLink[]>
        readonly link: (
          input: { readonly sessionId: string; readonly url: string } | { readonly sessionId: string; readonly number: number; readonly cwd: string },
        ) => Promise<ThreadLink>
        readonly unlink: (input: { readonly sessionId: string; readonly url: string }) => Promise<void>
      }
    | undefined
  /** Top-level threads, most recent first. */
  readonly threads: () => readonly ThreadChoice[]
  readonly thread: (sessionId: string) => ThreadChoice | undefined
  readonly openThread: (sessionId: string) => void
  /** Open a thread's Pull request view; false when no thread panel hosts it. */
  readonly openThreadView: (sessionId: string) => boolean
  /** Open the Pull requests page. */
  readonly openPage: () => void
}

export const ViewerServicesContext = createContext<ViewerServices | null>(null)

export const useViewerServices = (): ViewerServices => {
  const services = useContext(ViewerServicesContext)
  if (services === null) throw new Error('pull-request-viewer: ViewerServicesContext is missing; render views inside the provider.')
  return services
}
