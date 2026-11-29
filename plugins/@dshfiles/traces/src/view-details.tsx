import { ArrowLeftRightIcon, ChartGanttIcon } from '@dshfiles/plugin-ui/icons'
import type { ThreadViewDetail } from '@dshfiles/rich-composer/thread-view-details'
import type { TracesTranslate } from './locales.js'
import { ThreadLinks } from './thread-links.js'

/** The `conversation.view` id of the thread's Requests view. */
export const REQUESTS_VIEW_ID = 'dshfiles-traces-requests'

type GlyphProps = { readonly size?: number | undefined; readonly className?: string | undefined }

const TracesViewGlyph = (props: GlyphProps): JSX.Element => (
  <ChartGanttIcon aria-hidden size={props.size ?? 18} strokeWidth={1.6} {...(props.className === undefined ? {} : { className: props.className })} />
)
const RequestsViewGlyph = (props: GlyphProps): JSX.Element => (
  <ArrowLeftRightIcon aria-hidden size={props.size ?? 18} strokeWidth={1.6} {...(props.className === undefined ? {} : { className: props.className })} />
)

/**
 * What the thread's Traces and Requests views say about themselves where views are chosen (the New tab chooser and
 * Choose a view, through rich-composer's thread view facets): a sentence and a glyph each, instead of a bare title
 * beside the one generic glyph every thread view shared.
 */
export const traceViewDetails = (t: TracesTranslate): readonly ThreadViewDetail[] => [
  { viewId: ThreadLinks.viewId, description: () => t('viewTracesDescription'), icon: TracesViewGlyph },
  { viewId: REQUESTS_VIEW_ID, description: () => t('viewRequestsDescription'), icon: RequestsViewGlyph },
]
