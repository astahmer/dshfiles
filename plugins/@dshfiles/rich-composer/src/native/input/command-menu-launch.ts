/**
 * The composer's + button ("Add files or run commands", R1 of unslop round ten). It opens the rows typing `/` shows,
 * not one source. On an unsent new thread (a local draft) the Host command catalog cannot answer: it needs a Host
 * Session, which the draft only gets with its first content (so does the skill catalog). So there the + menu leaves
 * those sources out and offers the draft's own File row ({@link DraftFileSource}); once the thread exists, the catalog's File row takes over.
 */
import type { InputTriggerController, InputTriggerHit } from '../contract/input.ts'

/** The native Host command source (`dsh-client-ui-commands`): its catalog waits for a Host Session. */
export const HOST_COMMAND_SOURCE = 'command'

/** The `/` sources whose catalogs wait for a Host Session: the Host commands and the native skills. */
export const HOST_SESSION_SOURCES: readonly string[] = [HOST_COMMAND_SOURCE, 'skill']

/** The composer's File row on an unsent thread, a `/` source of its own. */
export const DRAFT_FILE_SOURCE = 'composer-draft-file'

export const CommandMenuLaunch = {
  /**
   * Toggle the + menu.
   * @param triggers - the Session's trigger controller.
   * @param hit - the caret as a synthetic `/` hit.
   * @param localDraft - true while the thread has no Host Session yet.
   */
  toggle: (triggers: Pick<InputTriggerController, 'toggleSource' | 'toggleTrigger'>, hit: InputTriggerHit, localDraft: boolean): void => {
    if (triggers.toggleTrigger === undefined) {
      triggers.toggleSource(HOST_COMMAND_SOURCE, hit)
      return
    }
    triggers.toggleTrigger(hit, localDraft ? { exclude: HOST_SESSION_SOURCES } : {})
  },
  /** The launcher snapshot's value while the + menu is open (the trigger char; a source name on an older build). */
  isOpen: (launcher: string | null): boolean => launcher === '/' || launcher === HOST_COMMAND_SOURCE,
}

/** The slice of the `/` source contract the File row needs (rich-composer does not depend on input-trigger). */
export interface DraftFileSourceShape {
  readonly trigger: '/'
  readonly name: string
  readonly showGroupTitle: false
  candidates(
    session: { readonly sessionId: string },
    request: { readonly query: string },
  ): Promise<readonly { readonly name: string; readonly label: string; readonly icon: unknown }[]>
  onPick(pick: { readonly candidate: { readonly name: string }; readonly session: { readonly sessionId: string } }): { readonly text: '' } | undefined
}

export const DraftFileSource = {
  /**
   * @param deps - `local`: whether the Session is still an unsent draft; `canPick`/`pick`: the composer's file picker;
   * `label`/`icon`: the same face as the catalog's File row.
   */
  create: (deps: {
    readonly local: (sessionId: string) => boolean
    readonly canPick: (sessionId: string) => boolean
    readonly pick: (sessionId: string) => void
    readonly label: () => string
    readonly icon: unknown
  }): DraftFileSourceShape => ({
    trigger: '/',
    name: DRAFT_FILE_SOURCE,
    showGroupTitle: false,
    candidates: async (session, request) => {
      if (!deps.local(session.sessionId) || !deps.canPick(session.sessionId)) return []
      const label = deps.label()
      const query = request.query.toLocaleLowerCase()
      if (query !== '' && !'file'.startsWith(query) && !label.toLocaleLowerCase().startsWith(query)) return []
      return [{ name: 'file', label, icon: deps.icon }]
    },
    onPick: pick => {
      if (pick.candidate.name !== 'file') return undefined
      deps.pick(pick.session.sessionId)
      return { text: '' }
    },
  }),
}

/** The injected `inputTriggers` service is untyped here; this is where it is checked before use. */
export const isSourceRegistry = (value: unknown): value is { registerSource(source: DraftFileSourceShape): () => void } =>
  typeof value === 'object' && value !== null && 'registerSource' in value && typeof value.registerSource === 'function'
