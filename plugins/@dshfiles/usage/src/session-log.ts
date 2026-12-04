import { zstdDecompressSync } from 'node:zlib'
import { Effect, FileSystem, Option, Schema } from 'effect'
import { completeZstdFrameEnds, zstdFrameEnd } from './zstd-frames.js'

/**
 * Reads DSH session logs (`session.v<N>.jsonl.zstd`) from a byte offset. The
 * JSONL persistence backend appends one independent, checksummed Zstandard
 * frame per durable batch, so a reader can resume at the end of the last
 * complete frame it decoded and never decompress the earlier ones again. A
 * frame the writer has not finished yet stays unread until the next pass.
 */

/**
 * One session-log line. Only `type` is checked: `seq` and `time` count only when they are numbers, and every consumer
 * decodes `data` (or, for the `session` header, the top-level fields) with its own schema.
 */
export interface LogRecord {
  readonly type: string
  readonly seq?: unknown
  readonly time?: unknown
  readonly data?: unknown
  readonly [key: string]: unknown
}

export interface LogChunk {
  readonly records: readonly LogRecord[]
  /** Byte offset just past the last complete frame read. */
  readonly endOffset: number
}

export class SessionLogReadFailed extends Schema.TaggedError<SessionLogReadFailed>()('SessionLogReadFailed', {
  path: Schema.String,
  fromOffset: Schema.Number,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `Could not read the session log ${this.path} from byte ${String(this.fromOffset)}.`
  }
}

const parseLines = (text: string, into: LogRecord[]): void => {
  for (const line of text.split('\n')) {
    if (line.length === 0) continue
    const value: unknown = JSON.parse(line)
    if (typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string') into.push({ ...value, type: value.type })
  }
}

const decodeChunk = (input: { readonly path: string; readonly fromOffset: number; readonly bytes: Buffer }): LogChunk => {
  const records: LogRecord[] = []
  if (!input.path.endsWith('.zstd')) {
    const lastNewline = input.bytes.lastIndexOf(0x0a)
    if (lastNewline < 0) return { records, endOffset: input.fromOffset }
    parseLines(input.bytes.subarray(0, lastNewline).toString('utf8'), records)
    return { records, endOffset: input.fromOffset + lastNewline + 1 }
  }
  let start = 0
  for (const end of completeZstdFrameEnds(input.bytes)) {
    parseLines(zstdDecompressSync(input.bytes.subarray(start, end)).toString('utf8'), records)
    start = end
  }
  return { records, endOffset: input.fromOffset + start }
}

/**
 * Read complete records up to `size`. With a window, stop at its last frame/newline, or finish just the first oversized record batch.
 * Untraced: one index pass reads thousands of files and owns the span.
 */
export const readLogFrom = Effect.fnUntraced(function* (input: {
  readonly path: string
  readonly fromOffset: number
  readonly size: number
  readonly windowBytes?: number
}) {
  if (input.size <= input.fromOffset) return { records: [], endOffset: input.fromOffset } satisfies LogChunk
  const fileSystem = yield* FileSystem.FileSystem
  const failed = (cause: unknown) => new SessionLogReadFailed({ path: input.path, fromOffset: input.fromOffset, cause })
  return yield* Effect.gen(function* () {
    const file = yield* fileSystem.open(input.path, { flag: 'r' }).pipe(Effect.mapError(failed))
    const remaining = input.size - input.fromOffset
    const window = input.windowBytes ?? remaining
    const read = (offset: number, length: number) =>
      file.readAlloc(length, { position: BigInt(input.fromOffset + offset) }).pipe(
        Effect.map(result => Option.match(result, { onNone: () => Buffer.alloc(0), onSome: b => Buffer.from(b.buffer, b.byteOffset, b.byteLength) })),
        Effect.mapError(failed),
      )
    let buffer = yield* read(0, Math.min(window, remaining))
    let length = buffer.length
    const decode = (bytes: Buffer) => Effect.try({ try: () => decodeChunk({ ...input, bytes }), catch: failed })
    const initial = yield* decode(buffer)
    if (initial.endOffset !== input.fromOffset || length === remaining || length === 0) return initial

    const frame = input.path.endsWith('.zstd') ? zstdFrameEnd(buffer, 0) : undefined
    let step = frame?.next()
    while (length < remaining) {
      const needed = step === undefined ? window : step.value - length
      if (step !== undefined && step.value > remaining) break
      const part = yield* read(length, Math.min(window, needed, remaining - length))
      if (part.length === 0) break
      const newline = frame === undefined ? part.indexOf(0x0a) : -1
      const added = newline < 0 ? part.length : newline + 1
      if (length + added > buffer.length) {
        const grown = Buffer.allocUnsafe(Math.min(remaining, Math.max(buffer.length * 2, length + added)))
        buffer.copy(grown, 0, 0, length)
        buffer = grown
      }
      part.copy(buffer, length, 0, added)
      length += added
      const prefix = buffer.subarray(0, length)
      if (newline >= 0) return yield* decode(prefix)
      step = yield* Effect.try({ try: () => frame?.next(prefix), catch: failed })
      if (step?.done) return yield* decode(prefix)
    }
    return initial
  }).pipe(Effect.scoped)
})
