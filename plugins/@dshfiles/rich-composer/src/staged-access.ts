/**
 * File access chosen on a new thread before its first message (unslop round ten R2). An unsent thread is a local draft
 * with no Host Session, so `/permission` has nothing to run in yet; the choice is staged here, the way the model picker
 * stages a model on the draft, and applied through the same `/permission <preset>` command once the Host Session
 * exists: as soon as the draft is created, and again, blocking, before the first message is sent. A send whose staged
 * access cannot be applied is refused and the draft kept, so a thread never starts with more access than was chosen.
 *
 * Staged choices are kept in browser storage, like the draft's staged model, so a reload before the first message keeps
 * them. An entry is removed once applied, or when the choice goes back to the thread's default.
 */
import { createStoredValue } from '@dshfiles/plugin-ui/hooks/stored-value'
import * as Schema from 'effect/Schema'

/** Runs one slash line in a Session; resolves to an error message, or null when the command ran. */
export type StagedAccessRunner = (sessionId: string, line: string) => Promise<string | null>

/** At most this many unsent threads keep a staged choice; the oldest goes first. */
const LIMIT = 50

const stagedSchema = Schema.Record(Schema.String, Schema.String)

type Storage = Pick<ReturnType<typeof createStoredValue<typeof stagedSchema>>, 'get' | 'set' | 'subscribe'>

export class StagedAccessStore {
  private runner: StagedAccessRunner | undefined
  private readonly inFlight = new Map<string, Promise<string | null>>()

  constructor(private readonly storage: Storage = createStoredValue({ key: 'dshfiles.composer.stagedAccess', schema: stagedSchema, fallback: {} })) {}

  readonly subscribe = (listener: () => void): (() => void) => this.storage.subscribe(listener)

  /** The preset staged for a thread, if any. */
  readonly get = (sessionId: string): string | undefined => this.storage.get()[sessionId]

  /**
   * Stage a preset for an unsent thread, or clear it with `undefined` (back to the default).
   * @returns false when browser storage refused the write.
   */
  readonly stage = (sessionId: string, preset: string | undefined): boolean => {
    const { [sessionId]: _previous, ...rest } = this.storage.get()
    if (preset === undefined) return this.storage.set(rest)
    const entries = Object.entries(rest)
    return this.storage.set(Object.fromEntries([...entries.slice(Math.max(0, entries.length - LIMIT + 1)), [sessionId, preset]]))
  }

  /** The client entry binds the Host's slash-command runner once it is composed. */
  readonly bind = (runner: StagedAccessRunner): (() => void) => {
    this.runner = runner
    return () => {
      if (this.runner === runner) this.runner = undefined
    }
  }

  /**
   * Apply a thread's staged preset through `/permission`. Concurrent callers share one run.
   * @returns null when nothing was staged or it applied (the entry is then removed); otherwise the error to show.
   */
  readonly apply = (sessionId: string): Promise<string | null> => {
    if (this.get(sessionId) === undefined) return Promise.resolve(null)
    const running = this.inFlight.get(sessionId)
    if (running !== undefined) return running
    const run = this.drain(sessionId).finally(() => this.inFlight.delete(sessionId))
    this.inFlight.set(sessionId, run)
    return run
  }

  /** Run until nothing is staged: a choice changed while the command ran is applied next, not dropped. */
  private readonly drain = async (sessionId: string): Promise<string | null> => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const preset = this.get(sessionId)
      if (preset === undefined) return null
      const runner = this.runner
      if (runner === undefined) return 'this DSH cannot change file access from the composer'
      const failure = await runner(sessionId, `/permission ${preset}`).catch((cause: unknown) => (cause instanceof Error ? cause.message : String(cause)))
      if (failure !== null) return failure
      if (this.get(sessionId) === preset) this.stage(sessionId, undefined)
    }
    return this.get(sessionId) === undefined ? null : 'file access kept changing; choose it again'
  }
}

/** The page-wide store the chip and the first send share. */
export const StagedAccess = new StagedAccessStore()
