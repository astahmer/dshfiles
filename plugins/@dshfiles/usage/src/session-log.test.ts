import { randomBytes } from 'node:crypto'
import { zstdCompressSync } from 'node:zlib'
import { expect, it } from '@effect/vitest'
import { Effect, Exit, FileSystem } from 'effect'
import { SessionLogFiles } from './indexer.js'
import { readLogFrom } from './session-log.js'
import { MeasuredFileSystemTest, PlatformTest } from './test-layers.js'

const windowBytes = 4 * 1024 * 1024
const line = (type: string, data: string) => Buffer.from(`${JSON.stringify({ type, data })}\n`)

it.layer(PlatformTest)(it => {
  it.effect('finishes only the oversized frame with the same peak read for short and long tails', () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* fileSystem.makeTempFileScoped({ suffix: '.jsonl.zstd' })
      const first = zstdCompressSync(line('large', randomBytes(windowBytes + 65536).toString('base64')))
      const small = zstdCompressSync(line('small', randomBytes(32768).toString('base64')))
      expect(first.length).toBeGreaterThan(windowBytes)
      const peaks: number[] = []
      for (const count of [2, 256]) {
        const bytes = Buffer.concat([first, ...Array<Buffer>(count).fill(small)])
        yield* fileSystem.writeFile(path, bytes)
        const requests: number[] = []
        const chunk = yield* SessionLogFiles.use(files => files.read({ path, size: bytes.length, fromOffset: 0 })).pipe(
          Effect.provide(SessionLogFiles.layer),
          Effect.provide(MeasuredFileSystemTest(requests)),
        )
        peaks.push(Math.max(...requests))
        expect(requests.reduce((total, size) => total + size, 0)).toBeLessThanOrEqual(first.length + windowBytes)
        expect(chunk.endOffset).toBe(first.length)
        expect(chunk.records.map(record => record.type)).toEqual(['large'])
      }
      expect(peaks[0]).toBeLessThanOrEqual(windowBytes)
      expect(peaks[1]).toBe(peaks[0])
    }),
  )

  it.effect('resumes oversized plain JSONL at the newline and leaves a partial line unread', () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* fileSystem.makeTempFileScoped({ suffix: '.jsonl' })
      const first = line('large', 'x'.repeat(windowBytes))
      const bytes = Buffer.concat([first, line('small', ''), Buffer.from('{')])
      yield* fileSystem.writeFile(path, bytes)
      const input = { path, size: bytes.length, fromOffset: 0, windowBytes }
      const large = yield* readLogFrom(input)
      expect(large.endOffset).toBe(first.length)
      const tail = yield* readLogFrom({ ...input, fromOffset: large.endOffset })
      expect(tail.records.map(record => record.type)).toEqual(['small'])
      expect(tail.endOffset).toBe(bytes.length - 1)
    }),
  )

  it.effect('rejects a window that could not make progress', () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* fileSystem.makeTempFileScoped({ suffix: '.jsonl' })
      yield* fileSystem.writeFile(path, line('small', ''))
      const exit = yield* Effect.exit(readLogFrom({ path, size: 1, fromOffset: 0, windowBytes: 0 }))
      expect(Exit.hasDies(exit)).toBe(true)
    }),
  )
})
