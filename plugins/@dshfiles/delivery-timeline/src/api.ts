import { defineApi, method } from '@dshfiles/dshx/api'
import { Schema } from 'effect'

export const repositorySchema = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u), Schema.isMaxLength(200))
export const checkSchema = Schema.Struct({
  id: Schema.Number,
  attempt: Schema.Number,
  name: Schema.String,
  url: Schema.String,
  sha: Schema.String,
  status: Schema.String,
  conclusion: Schema.NullOr(Schema.String),
  startedAt: Schema.String,
  updatedAt: Schema.String,
})
export const rowSchema = Schema.Struct({
  number: Schema.Number,
  title: Schema.String,
  url: Schema.String,
  sha: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  draft: Schema.Boolean,
  checks: Schema.Array(checkSchema),
  threads: Schema.Array(Schema.Struct({ sessionId: Schema.String, title: Schema.String, running: Schema.NullOr(Schema.Boolean) })),
  attention: Schema.Literals(['none', 'unattended-failure', 'activity-unknown']),
})
export const snapshotSchema = Schema.Struct({
  repository: Schema.String,
  checkedAt: Schema.Number,
  githubAt: Schema.NullOr(Schema.Number),
  linksAt: Schema.NullOr(Schema.Number),
  activityAt: Schema.NullOr(Schema.Number),
  warnings: Schema.Array(Schema.String),
  rows: Schema.Array(rowSchema),
  limited: Schema.Boolean,
})
export type TimelineSnapshot = typeof snapshotSchema.Type
export type TimelineRow = typeof rowSchema.Type
export const deliveryTimelineApi = defineApi({
  id: 'delivery-timeline',
  version: 1,
  owner: '@dshfiles/delivery-timeline',
  methods: {
    snapshot: method({
      input: Schema.Struct({ repository: repositorySchema }),
      output: snapshotSchema,
      description:
        'Read open GitHub pull requests and recent Actions runs for one explicit owner/repository, with DSH links and source timestamps. Does not merge, push, rerun checks, prompt agents or read transcripts. Requires gh authentication on the Host. Read-only.',
      tool: { name: 'delivery_timeline_read', readOnly: true, render: output => JSON.stringify(output) },
    }),
  },
})
