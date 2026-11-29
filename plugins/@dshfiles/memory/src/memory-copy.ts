import type { MemoryUsage } from './api.ts'

type Retrieval = MemoryUsage['retrieval']

/** Page copy for Memory: plain words, no ranking algorithm and no tool name. */
export class MemoryCopy {
  /** One line per tab, at most 72 characters. */
  static readonly description = (tab: 'notes' | 'threads' | 'analytics'): string => {
    if (tab === 'threads') return 'Thread digests and the memories each one produced.'
    if (tab === 'analytics') return 'What memory costs and whether it holds up.'
    return 'What your agents remember, where it comes from, and how it is used.'
  }

  /** The empty list's next step: how notes arrive, and the header's Add memory for one of your own (no second button). */
  static readonly emptyNotes = 'No notes yet. Agents save one when you correct them, or use Add memory to save one yourself.'

  static readonly noMatchingNotes = 'No notes match these filters.'
  static readonly clearNoteFilters = 'Clear filters'

  /**
   * With no note at all the list is one card as tall as its sentence, with no detail pane beside it: a full-height
   * empty card ran under the phone tab bar with a scroll bar of its own, and the detail hint sat at mid-height.
   */
  static readonly emptyLayout = (input: { readonly loaded: boolean; readonly hasNotes: boolean }): 'empty' | 'list' =>
    input.loaded && !input.hasNotes ? 'empty' : 'list'

  /**
   * How search ranks is a setting, not a page fact, so a search that works as asked shows nothing. Only the fallback
   * (semantic search asked for, keyword search serving) is named, with where to change it.
   */
  static readonly searchNotice = (retrieval: Retrieval): { readonly label: string; readonly detail: string } | null => {
    if (retrieval.requested !== 'hybrid' || retrieval.active === 'hybrid') return null
    return {
      label: 'Semantic search unavailable',
      detail: `${retrieval.reason ?? 'The embedding provider did not load.'} Memory searches by keywords until it does; change it in Settings › Memory.`,
    }
  }

  /** How a thread digest was written, without naming the ranking algorithm. */
  static readonly digestSource = (source: string | null): string => (source === 'model' ? 'by a model' : 'from the transcript')
}
