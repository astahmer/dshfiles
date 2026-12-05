const ZSTD_MAGIC = 0xfd2fb528

/** Yield the byte lengths needed to walk one frame; resume with the extended prefix. */
export function* zstdFrameEnd(buffer: Buffer, offset: number): Generator<number, number, Buffer> {
  while (buffer.length < offset + 5) buffer = yield offset + 5
  if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) throw new RangeError(`not a Zstandard frame at byte ${String(offset)}`)
  const descriptor = buffer.readUInt8(offset + 4)
  const contentSizeFlag = descriptor >>> 6
  const singleSegment = (descriptor & 0x20) !== 0
  const checksum = (descriptor & 0x04) !== 0
  const dictionaryFlag = descriptor & 0x03
  let cursor =
    offset +
    5 +
    (singleSegment ? 0 : 1) +
    (dictionaryFlag === 3 ? 4 : dictionaryFlag) +
    (contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag)
  while (true) {
    while (buffer.length < cursor + 3) buffer = yield cursor + 3
    const header = buffer.readUIntLE(cursor, 3)
    cursor += 3 + (((header >>> 1) & 3) === 1 ? 1 : header >>> 3)
    if ((header & 1) === 1) {
      const end = cursor + (checksum ? 4 : 0)
      while (buffer.length < end) buffer = yield end
      return end
    }
  }
}

/**
 * End offsets of the complete Zstandard frames in `buffer`; a torn final frame is left out. Shared with
 * `scripts/self-improve-log.ts`, so it imports nothing.
 */
export const completeZstdFrameEnds = (buffer: Buffer): number[] => {
  const ends: number[] = []
  let offset = 0
  while (offset < buffer.length) {
    const next = zstdFrameEnd(buffer, offset).next()
    if (!next.done) break
    ends.push(next.value)
    offset = next.value
  }
  return ends
}
