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

/** Yield the byte length needed to find the end of the first line; resume with the extended prefix. */
function* lineEnd(buffer: Buffer): Generator<number, number, Buffer> {
  let scanned = 0
  while (true) {
    const newline = buffer.indexOf(0x0a, scanned)
    if (newline >= 0) return newline + 1
    scanned = buffer.length
    buffer = yield buffer.length + 1
  }
}

/**
 * Read the complete records between `fromOffset` and `size`; a torn final frame or a partial line stays unread.
 * With `windowBytes`, read one window at a time and stop at its last complete frame or line. When the first frame or
 * line is larger than one window, keep reading window by window until that one record batch is complete, and return it.
 * Untraced: one index pass reads thousands of files and owns the span.
 */
export const readLogFrom = Effect.fnUntraced(function* (input: {
  readonly path: string
  readonly fromOffset: number
  readonly size: number
  readonly windowBytes?: number
}) {
  if (input.windowBytes !== undefined && (!Number.isSafeInteger(input.windowBytes) || input.windowBytes <= 0)) {
    return yield* Effect.die(new RangeError(`windowBytes must be a positive integer, got ${String(input.windowBytes)}`))
  }
  if (input.size <= input.fromOffset) return { records: [], endOffset: input.fromOffset } satisfies LogChunk
  const fileSystem = yield* FileSystem.FileSystem
  const failed = (cause: unknown) => new SessionLogReadFailed({ path: input.path, fromOffset: input.fromOffset, cause })
  const attempt = <A>(evaluate: () => A) => Effect.try({ try: evaluate, catch: failed })
  return yield* Effect.gen(function* () {
    const file = yield* fileSystem.open(input.path, { flag: 'r' }).pipe(Effect.mapError(failed))
    const remaining = input.size - input.fromOffset
    const window = input.windowBytes ?? remaining
    const read = (offset: number, length: number) =>
      file.readAlloc(length, { position: BigInt(input.fromOffset + offset) }).pipe(
        Effect.map(result =>
          Option.match(result, {
            onNone: () => Buffer.alloc(0),
            onSome: bytes => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
          }),
        ),
        Effect.mapError(failed),
      )
    const decode = (bytes: Buffer) => attempt(() => decodeChunk({ ...input, bytes }))
    let buffer = yield* read(0, Math.min(window, remaining))
    let length = buffer.length
    const initial = yield* decode(buffer)
    if (initial.endOffset !== input.fromOffset || length === remaining || length === 0) return initial

    const firstRecord = input.path.endsWith('.zstd') ? zstdFrameEnd(buffer, 0) : lineEnd(buffer)
    let step = yield* attempt(() => firstRecord.next())
    while (!step.done) {
      if (step.value > remaining) return initial
      const part = yield* read(length, Math.min(window, remaining - length))
      if (part.length === 0) return initial
      if (length + part.length > buffer.length) {
        const grown = Buffer.allocUnsafe(Math.min(remaining, Math.max(buffer.length * 2, length + part.length)))
        buffer.copy(grown, 0, 0, length)
        buffer = grown
      }
      part.copy(buffer, length)
      length += part.length
      const prefix = buffer.subarray(0, length)
      step = yield* attempt(() => firstRecord.next(prefix))
    }
    return yield* decode(buffer.subarray(0, step.value))
  }).pipe(Effect.scoped)
})
