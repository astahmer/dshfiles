import { describe, expect, it } from '@effect/vitest'
import { recordSpans } from '@dshfiles/dshx/tracing'
import { Effect } from 'effect'
import { Inhibitor, inhibitorCommand, type Inhibited } from './inhibitor.js'

describe('platform inhibitor command', () => {
  it('macOS holds a caffeinate assertion for this Host process', () => {
    expect(inhibitorCommand({ platform: 'darwin', pid: 4242 })).toEqual({ executable: 'caffeinate', args: ['-i', '-w', '4242'], tool: 'caffeinate' })
  })

  it('Linux blocks idle and sleep through systemd-inhibit', () => {
    const command = inhibitorCommand({ platform: 'linux', pid: 4242 })
    expect(command?.executable).toBe('systemd-inhibit')
    expect(command?.args).toEqual(['--what=idle:sleep', '--mode=block', 'sleep', 'infinity'])
  })

  it('Windows pins the thread execution state through PowerShell', () => {
    const command = inhibitorCommand({ platform: 'win32', pid: 4242 })
    expect(command?.executable).toBe('powershell')
    expect(command?.args.join(' ')).toContain('SetThreadExecutionState')
  })

  it('a platform with no inhibitor answers null rather than an invented command', () => {
    expect(inhibitorCommand({ platform: 'freebsd', pid: 4242 })).toBeNull()
  })

  it.effect('holds one span per inhibitor start, named for the work unit', () => {
    const recorder = recordSpans()
    const started: string[] = []
    const spawn = (command: { readonly executable: string }) =>
      Effect.sync((): Inhibited => {
        started.push(command.executable)
        return { stop: () => undefined }
      })
    return Effect.gen(function* () {
      const inhibitor = yield* Inhibitor
      yield* inhibitor.hold
      expect(started).toEqual(['caffeinate'])
      expect(recorder.span('keep-awake hold inhibitor').attributes).toEqual({ 'process.executable.name': 'caffeinate' })
      expect(recorder.named('keep-awake hold inhibitor')).toHaveLength(1)
    }).pipe(Effect.provide(Inhibitor.layer({ platform: 'darwin', pid: 4242, spawn })), Effect.ensuring(Effect.sync(() => recorder.stop())))
  })

  it.effect('fails with the platform as the missing tool when it offers no inhibitor', () =>
    Effect.gen(function* () {
      const inhibitor = yield* Inhibitor
      const failure = yield* Effect.flip(inhibitor.hold)
      expect(failure.tool).toBe('freebsd')
    }).pipe(Effect.provide(Inhibitor.layer({ platform: 'freebsd', pid: 4242 }))),
  )
})
