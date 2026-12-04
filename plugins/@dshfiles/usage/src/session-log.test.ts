import { randomBytes } from 'node:crypto'
import { zstdCompressSync } from 'node:zlib'
import { expect, it } from '@effect/vitest'
import { SessionLogFiles } from './indexer.js'
import { PlatformTest } from './test-layers.js'
import { Effect, FileSystem } from 'effect'
import { readLogFrom } from './session-log.js'

const windowBytes = 4 * 1024 * 1024
const line = (type: string, data: string) => Buffer.from(`${JSON.stringify({ type, data })}\n`)

it.layer(PlatformTest)(it => {
  it.effect('finishes only the oversized frame with the same peak read for short and long tails', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* fs.makeTempFileScoped({ suffix: '.jsonl.zstd' })
      const first = zstdCompressSync(line('large', randomBytes(windowBytes + 65536).toString('base64')))
      const small = zstdCompressSync(line('small', randomBytes(32768).toString('base64')))
      expect(first.length).toBeGreaterThan(windowBytes)
      for (const count of [2, 256]) {
        const bytes = Buffer.concat([first, ...Array<Buffer>(count).fill(small)])
        yield* fs.writeFile(path, bytes)
        const requests: number[] = []
        const measured = FileSystem.make({
          ...fs,
          open: (...args) =>
            fs.open(...args).pipe(
              Effect.map(file => ({
                ...file,
                readAlloc: (...input: Parameters<typeof file.readAlloc>) => {
                  requests.push(Number(input[0]))
                  return file.readAlloc(...input)
                },
              })),
            ),
        })
        const chunk = yield* SessionLogFiles.use(files => files.read({ path, size: bytes.length, fromOffset: 0 })).pipe(
          Effect.provide(SessionLogFiles.layer),
          Effect.provideService(FileSystem.FileSystem, measured),
        )
        expect(Math.max(...requests)).toBe(windowBytes)
        expect(requests.reduce((sum, size) => sum + size, 0)).toBe(first.length)
        expect(chunk.endOffset).toBe(first.length)
        expect(chunk.records.map(r => r.type)).toEqual(['large'])
      }
    }),
  )

  it.effect('resumes oversized plain JSONL at the newline and leaves a partial line unread', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* fs.makeTempFileScoped({ suffix: '.jsonl' })
      const first = line('large', 'x'.repeat(windowBytes))
      const bytes = Buffer.concat([first, line('small', ''), Buffer.from('{')])
      yield* fs.writeFile(path, bytes)
      const input = { path, size: bytes.length, fromOffset: 0, windowBytes }
      const large = yield* readLogFrom(input)
      expect(large.endOffset).toBe(first.length)
      const tail = yield* readLogFrom({ ...input, fromOffset: large.endOffset })
      expect(tail.records.map(r => r.type)).toEqual(['small'])
      expect(tail.endOffset).toBe(bytes.length - 1)
    }),
  )
})
