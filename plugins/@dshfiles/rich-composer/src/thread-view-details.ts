/**
 * What a thread view says about itself where views are chosen (unslop round ten, R5 neighbours), published as the
 * `@dshfiles/rich-composer/thread-view-details` dshx module. Each non-Chat `conversation.view` becomes a page of the
 * thread panel with a guide entry (thread-view-facets.tsx); without details every one of them drew the same glyph and
 * no description in the New tab chooser and "Choose a view". The plugin that owns a view adds one row here, keyed by
 * the view id: `api.add(ThreadViewDetails, { viewId, description, icon })`. A view without a row keeps the generic glyph
 * and no description.
 *
 * Imports no provider and React only for a type: a plugin that describes its view depends on rich-composer, never the
 * reverse (docs/plugin-boundaries.md).
 */
import { defineRegistry } from '@dshfiles/dshx/client'
import type { ComponentType } from 'react'

/** The guide's glyph props: a lucide icon wrapped to take a numeric size, drawn before the title. */
export type ThreadViewGlyph = ComponentType<{ readonly size?: number | undefined; readonly className?: string | undefined }>

export interface ThreadViewDetail {
  /** The `conversation.view` id this row describes (`trajectory`, a plugin's view id). */
  readonly viewId: string
  /** One sentence on what the view shows, in the current language. */
  readonly description: () => string
  /** The view's own glyph; the generic view glyph when absent. */
  readonly icon?: ThreadViewGlyph
}

export const ThreadViewDetails = defineRegistry<ThreadViewDetail>('@dshfiles/rich-composer.thread-view-detail')
