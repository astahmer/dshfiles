import { PullRequestsPage } from './page.js'
import { ThreadPullRequestView } from './thread-view.js'

/** What the client entry loads on first open: the page and the thread view, with everything they render. */
export class LazyViews {
  static readonly PullRequestsPage = PullRequestsPage
  static readonly ThreadPullRequestView = ThreadPullRequestView
}
