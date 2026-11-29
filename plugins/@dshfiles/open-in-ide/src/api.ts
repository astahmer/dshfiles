import { defineApi, method } from '@dshfiles/dshx/api'
import { Schema } from 'effect'

const text = (maximum: number) => Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(maximum))

const targetInput = Schema.Struct({
  sessionId: Schema.optional(
    text(128).annotate({
      description: 'Thread whose folder to open, resolved by this Host for that thread; defaults to the calling agent’s own thread. Not with path.',
    }),
  ),
  path: Schema.optional(text(4096).annotate({ description: 'A folder to open when no thread is meant. Not with sessionId.' })),
})

/** Where a thread works (the thread workspace it moved into, else its own working directory), or a folder named directly. */
export const TARGET_SOURCES = ['thread-workspace', 'working-directory', 'folder'] as const
export type TargetSource = (typeof TARGET_SOURCES)[number]

const SOURCE_LABELS = {
  'thread-workspace': 'thread workspace',
  'working-directory': 'working directory',
  folder: 'folder',
} as const satisfies Record<TargetSource, string>

export const targetSchema = Schema.Struct({
  path: Schema.String,
  source: Schema.Literals(TARGET_SOURCES),
  application: Schema.String,
})
export type OpenTarget = typeof targetSchema.Type

export const openInIdeApi = defineApi({
  id: 'open-in-ide',
  version: 1,
  owner: '@dshfiles/open-in-ide',
  methods: {
    settings: method({
      input: Schema.Struct({}),
      output: Schema.Struct({ application: Schema.String, headerButton: Schema.Boolean }),
      tags: ['open-in-ide-settings'],
      description: 'The application the Open in button uses, and whether the button shows. Read-only.',
    }),
    target: method({
      input: targetInput,
      output: targetSchema,
      description: 'The folder a thread works in (its thread workspace when it moved into one) and the application that would open it. Read-only.',
      tool: {
        name: 'ide_target',
        readOnly: true,
        render: output => `${output.application} would open ${output.path} (${SOURCE_LABELS[output.source]}).`,
      },
    }),
    open: method({
      input: targetInput,
      output: targetSchema,
      description:
        'Open the folder a thread works in (its thread workspace when it moved into one) in the configured IDE on the macOS machine running this DSH Host; an IDE that already has it open comes to the front. A thread that runs on another host is refused. Run only when the user asked to open it.',
      tool: { name: 'ide_open', readOnly: false, render: output => `Opened ${output.path} in ${output.application}.` },
    }),
  },
})
