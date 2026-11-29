import type { FileUploadValue } from '@deepseek-ai/dsh-client-file-upload/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { defineApi, event, method as defineMethod, zodSchemaFromEffect } from '@dshfiles/dshx/api'
import type { ApiMethodOptions, ApiToolExposure } from '@dshfiles/dshx/api'
import { nativeRpcRequestSchema } from '@dshfiles/dshx/platform/native-rpc'
import type { NativeRpcRequest as DshxNativeRpcRequest } from '@dshfiles/dshx/platform/native-rpc'
import {
  hostConnectorSchema,
  hostWeightSchema,
  linkListenSchema,
  linkPortSchema,
  linkSettingsSchema,
  linkUrlSchema,
  runtimeIdentitySchema,
  runtimeLocatorSchema,
} from './records.js'
import { SchemaFields } from './schema.js'

const method = <const Input extends Schema.ConstraintDecoder<unknown>, const Output extends Schema.ConstraintDecoder<unknown>>(
  options: Omit<ApiMethodOptions<Input, Output>, 'tool'> & {
    readonly input: Input
    readonly output: Output
    readonly tool?: ApiToolExposure<Output['Type']>
  },
) => defineMethod(options)

/** Model-facing text for a structured tool result. */
const compactJson = <Output>(output: Output): string => JSON.stringify(output)

const idSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))
const sessionIdSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))
const brandedSessionIdSchema = Schema.declare<SessionId>((value): value is SessionId => typeof value === 'string' && value.length > 0 && value.length <= 256)

export type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue }
export type LocalProjectFileCandidate = {
  readonly path: string
  readonly bytes: number
  readonly ignored: boolean
  readonly copyable: boolean
  readonly copyReason?: 'potential-secret' | 'too-large' | undefined
}

export const jsonValueSchema: Schema.ConstraintDecoder<JsonValue> = Schema.suspend(() =>
  Schema.Union([
    Schema.String,
    Schema.Number.check(Schema.isFinite()),
    Schema.Boolean,
    Schema.Null,
    Schema.Array(jsonValueSchema),
    Schema.Record(Schema.String, jsonValueSchema),
  ]),
)

const hostSummarySchema = Schema.Struct({
  id: idSchema,
  name: Schema.String,
  connector: hostConnectorSchema,
  runtimeCount: Schema.Number.check(Schema.isFinite()).check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0)),
  hidden: Schema.Boolean,
  weight: Schema.optional(hostWeightSchema),
  fetchBeforeThread: Schema.optional(Schema.Boolean),
})

const failureSchema = Schema.Struct({
  code: Schema.String.check(Schema.isMaxLength(128)),
  message: Schema.String.check(Schema.isMaxLength(2048)),
  details: Schema.optional(Schema.Record(Schema.String, jsonValueSchema)),
})

const runtimeSummarySchema = Schema.Struct({
  id: idSchema,
  hostId: idSchema,
  name: Schema.String,
  identity: Schema.NullOr(runtimeIdentitySchema),
  remoteHome: Schema.optional(Schema.String),
  lastSeenAt: Schema.optional(SchemaFields.dateTimeString),
  /** Whether a pooled connection is open right now. */
  connected: Schema.Boolean,
  lastError: Schema.optional(Schema.Struct({ ...failureSchema.fields, at: SchemaFields.dateTimeString })),
})

const workspaceSchema = Schema.Struct({
  runtimeId: idSchema,
  workspaceId: Schema.String,
  path: Schema.String,
  title: Schema.String,
  sessionIds: Schema.Array(Schema.String),
})

const sessionSchema = Schema.Struct({
  runtimeId: idSchema,
  sessionId: Schema.String,
  cwd: Schema.optional(Schema.String),
  /** The remote thread's title projection when the runtime reports one; an older Host omits it. */
  title: Schema.optional(Schema.String),
  running: Schema.Boolean,
  blank: Schema.Boolean,
  updatedAt: Schema.Number.check(Schema.isFinite()),
})

const runtimeStatusSchema = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    runtime: runtimeSummarySchema,
    workspaces: Schema.Array(workspaceSchema),
    sessions: Schema.Array(sessionSchema),
    /** The owning runtime's archived set: its session list still carries archived threads, so a row needs this read. */
    archivedSessionIds: Schema.Array(sessionIdSchema).check(Schema.isMaxLength(10_000)),
    stale: Schema.optional(Schema.Literal(true)),
    refreshing: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    ok: Schema.Literal(false),
    hostId: idSchema,
    runtimeId: idSchema,
    code: Schema.String,
    message: Schema.String,
    stale: Schema.Literal(true),
    refreshing: Schema.optional(Schema.Boolean),
    lastSeenAt: Schema.optional(SchemaFields.dateTimeString),
  }),
])

export const resourceSnapshotSchema = Schema.Struct({
  sampledAt: SchemaFields.dateTimeString,
  platform: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(32)),
  cpuCount: Schema.Number.check(Schema.isFinite()).check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0)).check(Schema.isLessThanOrEqualTo(4096)),
  loadAverage1m: Schema.NullOr(Schema.Number.check(Schema.isFinite()).check(Schema.isGreaterThanOrEqualTo(0))),
  memoryTotalBytes: Schema.Number.check(Schema.isFinite()).check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0)),
  memoryFreeBytes: Schema.Number.check(Schema.isFinite()).check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0)),
}).check(Schema.makeFilter(snapshot => (snapshot.memoryFreeBytes <= snapshot.memoryTotalBytes ? true : 'Free memory cannot exceed total memory.')))

const resourceProbeSchema = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), snapshot: resourceSnapshotSchema }),
  Schema.Struct({ ok: Schema.Literal(false), code: Schema.String.check(Schema.isMaxLength(128)), message: Schema.String.check(Schema.isMaxLength(512)) }),
])

const resourcePoolEntrySchema = Schema.Struct({
  hostId: idSchema,
  hostName: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
  runtimeId: Schema.NullOr(idSchema),
  destination: Schema.NullOr(Schema.Struct({ kind: Schema.Literal('runtime'), runtimeId: idSchema })),
  hidden: Schema.Boolean,
  weight: Schema.optional(hostWeightSchema),
  probe: resourceProbeSchema,
  stale: Schema.Boolean,
  refreshing: Schema.Boolean,
})

const resourceSelectionSchema = Schema.Struct({
  hostId: idSchema,
  hostName: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
  runtimeId: idSchema,
  score: Schema.Number.check(Schema.isFinite()).check(Schema.isGreaterThanOrEqualTo(0)),
})

const resourcePoolSchema = Schema.Struct({
  hosts: Schema.Array(resourcePoolEntrySchema).check(Schema.isMaxLength(64)),
  selected: Schema.NullOr(resourceSelectionSchema),
})

const failedSchema = Schema.Struct({ ...failureSchema.fields, ok: Schema.Literal(false) })
const runtimeRegistrationSchema = Schema.Union([Schema.Struct({ ok: Schema.Literal(true), runtime: runtimeSummarySchema }), failedSchema])
const linkStatusSchema = Schema.Struct({
  settings: linkSettingsSchema,
  listening: Schema.Boolean,
  urls: Schema.Array(Schema.String),
  peerCount: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  error: Schema.optional(failureSchema),
})
const linkPeerSummarySchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  runtimeId: Schema.optional(Schema.String),
  createdAt: SchemaFields.dateTimeString,
  /** The host this machine holds for the same runtime, when the link goes both ways. */
  hostId: Schema.optional(idSchema),
})
const linkBackSchema = Schema.Union([Schema.Struct({ ok: Schema.Literal(true), url: Schema.String }), failedSchema])
const remoteHomeSchema = Schema.Trim.check(Schema.isMinLength(2), Schema.isMaxLength(1024), Schema.isPattern(/^\/(?!.*(?:^|\/)\.\.(?:\/|$)).+$/))
const sshTargetSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(255), Schema.isPattern(/^(?:[A-Za-z0-9._-]+@)?[A-Za-z0-9][A-Za-z0-9._-]*$/))
const connectionTestStepSchema = Schema.Struct({
  step: Schema.Literals(['ssh', 'runtime', 'identity']),
  ok: Schema.Boolean,
  ms: Schema.Number.check(Schema.isFinite()).check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0)),
  code: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
})
const directoryEntrySchema = Schema.Struct({ name: Schema.String, path: Schema.String, hidden: Schema.Boolean })
export const maxDirectoryEntries = 2_000
export const directoryListingSchema = Schema.Struct({
  path: Schema.String,
  home: Schema.String,
  crumbs: Schema.Array(directoryEntrySchema),
  entries: Schema.Array(directoryEntrySchema).check(Schema.isMaxLength(maxDirectoryEntries)),
  truncated: Schema.Boolean,
})
const fileReferenceCandidateSchema = Schema.Struct({ path: Schema.String.check(Schema.isMaxLength(4096)), kind: Schema.Literals(['file', 'directory']) })
export const fileReferenceCandidatesSchema = Schema.Array(fileReferenceCandidateSchema).check(Schema.isMaxLength(1000))
const encodedFileDataSchema = Schema.String.check(
  Schema.isMaxLength(32_000_000),
  Schema.isPattern(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u),
)
const fileUploadValueShapeSchema = Schema.Struct({
  receiptId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  file: Schema.Struct({
    attachmentId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
    name: Schema.String.check(Schema.isMaxLength(1024)),
    bytes: Schema.Number.check(Schema.isFinite(), Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  }),
})
const isFileUploadValue = (value: unknown): value is FileUploadValue =>
  Schema.decodeUnknownResult(fileUploadValueShapeSchema, { onExcessProperty: 'error' })(value)._tag === 'Success'
export const fileUploadValueSchema: Schema.ConstraintDecoder<FileUploadValue> = Schema.declare(isFileUploadValue)
const modelSelectionSchema = Schema.Struct({
  provider: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  model: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  reasoningEffort: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128))),
})
const modelCatalogModelSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.optional(Schema.String),
  reasoning: Schema.optional(
    Schema.Struct({
      efforts: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String, description: Schema.optional(Schema.String) })),
      defaultEffort: Schema.optional(Schema.String),
    }),
  ),
})
const modelCatalogGroupSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  models: Schema.Array(modelCatalogModelSchema),
})
const modelCatalogFailureSchema = Schema.Struct({ id: Schema.String, name: Schema.String, message: Schema.String })
const transcriptEntrySchema = Schema.Struct({
  seq: Schema.Number.check(Schema.isFinite()).check(Schema.isInt()),
  kind: Schema.Literals(['user', 'assistant', 'tool', 'status']),
  text: Schema.String,
})
const transcriptWaitingSchema = Schema.Struct({
  kind: Schema.Literals(['question', 'tool']),
  tool: Schema.String,
  since: Schema.Number.check(Schema.isFinite()).check(Schema.isInt()),
})
const fetchBeforeThreadSchema = Schema.Struct({ ok: Schema.Boolean, detail: Schema.String })
const remoteThreadSchema = Schema.Struct({
  runtimeId: idSchema,
  sessionId: sessionIdSchema,
  cwd: Schema.String,
  title: Schema.String,
  mention: Schema.optional(Schema.String.check(Schema.isMaxLength(2048))),
  createdAt: SchemaFields.dateTimeString,
  hostName: Schema.String,
  connected: Schema.Boolean,
})
/** jj-integration declares its API with this identity and multi-host calls it on remote runtimes with the same one. */
export const jjThreadsApiIdentity = { packageId: '@dshfiles/jj-integration', apiId: 'jj-threads', version: 1 } as const
/** jj-integration methods a manager may call on a remote runtime; the folder and bookmark pickers need these. */
const remotePluginMethodSchema = Schema.Literals(['projects', 'classifyWorkspaces', 'destination', 'provision', 'noFolder'])
/** The JJ thread actions a mirrored thread reaches on its owner; each one names that thread's own folder. */
const sessionJjMethodSchema = Schema.Literals(['threadAt', 'integrationProgress', 'land', 'queueLand', 'cancelQueuedLand', 'discard'])
/** The repository reads and actions a mirrored thread reaches on its owner, by the API that serves them there. */
export const sessionRepositoryReads = {
  jujutsu: [
    'registerRepository',
    'load',
    'graphPage',
    'workspaces',
    'graphNavigation',
    'revisionRelationship',
    'graphSlice',
    'referenceGraph',
    'referenceTitles',
    'details',
    'revisionFiles',
    'editTimes',
    'workingDiff',
    'prepare',
  ],
  'jujutsu-composer': ['context', 'diff'],
} as const
/** These change the repository, so a reply lost after sending is never treated as safe to repeat. */
export const sessionRepositoryWrites = ['openRepository', 'confirm'] as const
const sessionRepositoryMethodSchema = Schema.Literals([
  ...sessionRepositoryReads.jujutsu,
  ...sessionRepositoryReads['jujutsu-composer'],
  ...sessionRepositoryWrites,
])
/**
 * Read-only plugin methods another plugin of this Host may call on a remote runtime, as `<api id>/<method>`. Only these
 * pass: a peer can read what it replicates and nothing else, and no call here writes on the remote runtime.
 */
export const remotePeerReadCalls = ['backlog/peerInfo', 'backlog/peerOpsSince', 'backlog/peerFiles'] as const
const remotePeerReadCallSchema = Schema.Literals(remotePeerReadCalls)
export const jjRevisionEffectSchema = Schema.Struct({
  changeId: Schema.String,
  commitId: Schema.String,
  description: Schema.String,
  conflict: Schema.Boolean,
  /** Author time, epoch ms: when the work was written, not when it was last rebased. Absent on older Hosts. */
  at: Schema.optional(Schema.Number.check(Schema.isFinite()).check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0))),
})

export const jjThreadEffectSchema = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  workspaceId: Schema.NullOr(Schema.String),
  workspaceTitle: Schema.optional(Schema.String),
  sessionIds: Schema.Array(Schema.String).check(Schema.isMaxLength(10_000)),
  finished: Schema.Boolean,
  canRebase: Schema.optional(Schema.Boolean),
  missing: Schema.Boolean,
  behind: Schema.Boolean,
  behindCount: Schema.optional(Schema.Number.check(Schema.isFinite()).check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0))),
  /**
   * Described, conflict-free pending work the bookmark moved past and nobody changed for the Host's stale window: the
   * row still lands one workspace at a time but leaves Ready and the inbox.
   */
  stale: Schema.optional(Schema.Boolean),
  rebasedAt: Schema.optional(Schema.Number.check(Schema.isFinite()).check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0))),
  rebasedTipChangeId: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128))),
  integrationQueuedAt: Schema.optional(Schema.Number.check(Schema.isFinite()).check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0))),
  integrationQueueEvents: Schema.optional(
    Schema.Array(
      Schema.Struct({
        at: Schema.Number.check(Schema.isFinite()).check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0)),
        kind: Schema.Literals(['queued', 'unqueued']),
      }),
    ).check(Schema.isMaxLength(10_000)),
  ),
  integrations: Schema.optional(
    Schema.Array(
      Schema.Struct({
        at: Schema.Number.check(Schema.isFinite()).check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0)),
        tipChangeId: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128))),
      }),
    ).check(Schema.isMaxLength(10_000)),
  ),
  unlanded: Schema.Array(jjRevisionEffectSchema).check(Schema.isMaxLength(10_000)),
  /**
   * Totals over every unlanded revision, present when `unlanded` holds only the newest of them (a `repositories` read
   * with `revisionLimit`); `threadAt` keeps the full list.
   */
  unlandedSummary: Schema.optional(
    Schema.Struct({
      total: Schema.Number.check(Schema.isFinite()).check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0)),
      conflicted: Schema.Number.check(Schema.isFinite()).check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0)),
      undescribed: Schema.Number.check(Schema.isFinite()).check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0)),
    }),
  ),
})

export const jjRepositoryEffectSchema = Schema.Struct({
  repoRoot: Schema.String.check(Schema.isMaxLength(4096)),
  title: Schema.String.check(Schema.isMaxLength(512)),
  workspaceId: Schema.NullOr(Schema.String),
  /** The project's main branch: what its threads start from and land on. Absent from a Host older than this field. */
  bookmark: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(512))),
  bookmarks: Schema.Array(Schema.String.check(Schema.isMaxLength(512)))
    .check(Schema.isMaxLength(10_000))
    .pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  threads: Schema.Array(jjThreadEffectSchema).check(Schema.isMaxLength(10_000)),
})

export const jjRepositoriesEffectSchema = Schema.Struct({
  repositories: Schema.Array(jjRepositoryEffectSchema).check(Schema.isMaxLength(200)),
  refreshing: Schema.optional(Schema.Boolean),
  refreshFailed: Schema.optional(Schema.Boolean),
})

/**
 * `@dshfiles/jj-integration` composes these four schemas with Zod in its own contract, so they stay Zod until that
 * plugin finishes its Effect conversion; the Effect twins above are the contract this bundle publishes.
 */
/**
 * `@dshfiles/jj-integration` composes these with zod in its own contract (z.infer, z.array, .nullable), so they are
 * published as zod views of the Effect schemas above rather than a second hand-written schema.
 */
export const jjRevisionSchema = zodSchemaFromEffect(jjRevisionEffectSchema)

export const jjThreadSchema = zodSchemaFromEffect(jjThreadEffectSchema)

export const jjRepositorySchema = zodSchemaFromEffect(jjRepositoryEffectSchema)

export const jjRepositoriesSchema = zodSchemaFromEffect(jjRepositoriesEffectSchema)

export type JjRevisionView = Schema.Schema.Type<typeof jjRevisionEffectSchema>
export type JjThreadView = Schema.Schema.Type<typeof jjThreadEffectSchema>
export type JjRepositoryView = Schema.Schema.Type<typeof jjRepositoryEffectSchema>

export const nativeRpcSchema: Schema.ConstraintDecoder<DshxNativeRpcRequest> = Schema.declare(
  (value): value is DshxNativeRpcRequest => Schema.is(nativeRpcRequestSchema)(value),
  { toJsonSchema: () => Schema.toJsonSchemaDocument(nativeRpcRequestSchema).schema },
)

const nativeValueSchema = Schema.Union([
  Schema.Struct({
    items: Schema.Array(
      Schema.Struct({
        sessionId: sessionIdSchema,
        updatedAt: Schema.Number.check(Schema.isFinite()),
        running: Schema.Boolean,
        blank: Schema.Boolean,
        agentAvailable: Schema.optional(Schema.Boolean),
        cwd: Schema.optional(Schema.String),
      }).pipe(SchemaFields.passthrough),
    ).check(Schema.isMaxLength(10_000)),
  }).pipe(SchemaFields.passthrough),
  Schema.Struct({
    items: Schema.Array(Schema.Struct({ sessionId: sessionIdSchema, snippet: Schema.String }).pipe(SchemaFields.passthrough)).check(Schema.isMaxLength(10_000)),
    hasMore: Schema.Boolean,
  }).pipe(SchemaFields.passthrough),
  Schema.Struct({ sessionId: sessionIdSchema, agentPreset: Schema.optional(Schema.String) }).pipe(SchemaFields.passthrough),
  Schema.Struct({ accepted: Schema.Literal(true) }).pipe(SchemaFields.passthrough),
  Schema.Struct({ title: Schema.String, seq: Schema.Number.check(Schema.isFinite()) }).pipe(SchemaFields.passthrough),
  Schema.Struct({ records: Schema.Array(jsonValueSchema).check(Schema.isMaxLength(10_000)), hasMore: Schema.Boolean }).pipe(SchemaFields.passthrough),
  Schema.Struct({ archivedSessionIds: Schema.Array(sessionIdSchema).check(Schema.isMaxLength(10_000)) }).pipe(SchemaFields.passthrough),
])

export const nativeRpcResultSchema = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), value: nativeValueSchema }),
  Schema.Struct({ ok: Schema.Literal(false), code: Schema.String, message: Schema.String }),
])

const trimmedStringSchema = <S extends Schema.ConstraintDecoder<string>>(schema: S) => {
  const constraints = { ...Schema.toJsonSchemaDocument(schema).schema }
  delete constraints.type

  return Schema.String.check(
    Schema.makeFilter(
      value => {
        const result = Schema.decodeUnknownResult(schema)(value.trim())
        return result._tag === 'Success' ? true : result.failure.message
      },
      { toJsonSchema: () => constraints },
    ),
  ).pipe(Schema.decodeTo(Schema.Trim))
}
const stringMinLength = (minimum: number) =>
  Schema.makeFilter((value: string) => (value.length >= minimum ? true : 'Expected a longer string.'), {
    toJsonSchema: () => ({ minLength: minimum }),
  })
const remotePathSchema = trimmedStringSchema(
  Schema.String.check(stringMinLength(2), Schema.isMaxLength(4096), Schema.isPattern(/^\/(?!.*(?:^|\/)\.\.(?:\/|$)).+$/u)),
)
const cloneDestinationSchema = Schema.Union([
  remotePathSchema,
  trimmedStringSchema(Schema.String.check(stringMinLength(3), Schema.isMaxLength(4096), Schema.isPattern(/^~\/(?!\.\.(?:\/|$))(?!.*\/\.\.(?:\/|$)).+$/u))),
])
const localProjectPathSchema = trimmedStringSchema(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)))
const protocolControlCharacterCodes = new Set([0, 9, 10, 13])
const projectOriginPathSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)).check(
  Schema.makeFilter(path =>
    path.split('').every(character => !protocolControlCharacterCodes.has(character.charCodeAt(0))) ? true : 'Paths cannot contain protocol control characters.',
  ),
)
const projectOriginsInputSchema = Schema.Struct({
  localPaths: Schema.Array(projectOriginPathSchema).check(Schema.isMaxLength(200)),
  remote: Schema.Array(Schema.Struct({ runtimeId: idSchema, paths: Schema.Array(projectOriginPathSchema).check(Schema.isMaxLength(200)) })).check(
    Schema.isMaxLength(64),
  ),
})
const projectOriginsOutputSchema = Schema.Struct({
  origins: Schema.Array(
    Schema.Struct({
      kind: Schema.Literals(['local', 'remote']),
      runtimeId: Schema.optional(idSchema),
      path: projectOriginPathSchema,
      origin: Schema.NullOr(Schema.String.check(Schema.isMaxLength(4096))),
    }),
  ).check(Schema.isMaxLength(13_000)),
  pending: Schema.optional(Schema.Boolean),
})
const localProjectFilePathSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)).check(
  Schema.makeFilter(path =>
    !path.includes('\0') && !path.startsWith('/') && path.split('/').every(segment => segment.length > 0 && segment !== '.' && segment !== '..')
      ? true
      : 'Invalid input',
  ),
)
const repositoryUrlSchema = trimmedStringSchema(
  Schema.String.check(
    Schema.isMaxLength(2048),
    Schema.isPattern(
      /^(?:https:\/\/[A-Za-z0-9.-]+(?::[0-9]+)?\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*(?:\.git)?|git@[A-Za-z0-9.-]+:[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*(?:\.git)?)$/u,
    ),
  ),
)
export type ProjectOriginsInput = Schema.Schema.Type<typeof projectOriginsInputSchema>

export const cloneProjectInputEffectSchema = Schema.Struct({
  runtimeId: idSchema,
  repositoryUrl: repositoryUrlSchema,
  destinationPath: cloneDestinationSchema,
  copyFromPath: Schema.optionalKey(localProjectPathSchema),
  copyPaths: Schema.optionalKey(Schema.Array(localProjectFilePathSchema).check(Schema.isMaxLength(128))),
  includeIgnored: Schema.optionalKey(Schema.Boolean),
}).check(
  Schema.makeFilter(input => {
    const issues: string[] = []
    if ((input.copyFromPath === undefined) !== (input.copyPaths === undefined)) {
      issues.push('Local source folder and selected file list must be supplied together.')
    }
    if (input.includeIgnored === true && input.copyFromPath === undefined) {
      issues.push('Scanning ignored files requires an explicit local source folder.')
    }
    return issues
  }),
)

const profileNameSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(64), Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u))

const semanticVersionSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(64), Schema.isPattern(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u))

const repositorySchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(1024),
  Schema.isPattern(/^(?:https:\/\/[^\s]+|git@[^\s]+|ssh:\/\/[^\s]+)$/u),
)

const provisionStepSchema = Schema.Literals(['node', 'checkout', 'install', 'build', 'cli', 'profile', 'runtime'])

const remoteNodeSchema = Schema.Struct({
  path: Schema.optional(Schema.String),
  version: Schema.optional(Schema.String),
  resolved: Schema.optional(Schema.String),
  nix: Schema.Boolean,
})

const checkoutRecoverySchema = Schema.Struct({ label: Schema.String, command: Schema.optional(Schema.String) })

const hostUpdateResultSchema = Schema.Struct({
  ok: Schema.Boolean,
  applied: Schema.Boolean,
  checkoutPath: Schema.String,
  revision: Schema.optional(Schema.String),
  rebuilt: Schema.Array(Schema.String),
  restartNeeded: Schema.Boolean,
  detail: Schema.String,
  // Optional so a client that hot-reloaded ahead of its Host still reads an older result.
  incoming: Schema.optional(Schema.Number),
  outgoing: Schema.optional(Schema.Number),
  recovery: Schema.optional(Schema.Array(checkoutRecoverySchema)),
})

const remoteFactsSchema = Schema.Struct({
  uname: Schema.String,
  osVersion: Schema.optional(Schema.String),
  user: Schema.optional(Schema.String),
  home: Schema.optional(Schema.String),
  node: remoteNodeSchema,
  fnm: Schema.Struct({ path: Schema.optional(Schema.String), nodes: Schema.Array(Schema.Struct({ version: Schema.String, path: Schema.String })) }),
  dsh: Schema.Struct({ path: Schema.optional(Schema.String), version: Schema.optional(Schema.String) }),
  jj: Schema.Struct({ path: Schema.optional(Schema.String), version: Schema.optional(Schema.String) }),
  pnpm: Schema.Struct({
    path: Schema.optional(Schema.String),
    version: Schema.optional(Schema.String),
    globalVirtualStore: Schema.optional(Schema.String),
  }),
  launch: Schema.Struct({
    files: Schema.Array(Schema.String),
    port: Schema.optional(Schema.Number.check(Schema.isFinite()).check(Schema.isInt())),
    pid: Schema.optional(Schema.Number.check(Schema.isFinite()).check(Schema.isInt())),
  }),
  profile: Schema.Struct({
    path: Schema.String,
    exists: Schema.Boolean,
    pluginLinks: Schema.Number.check(Schema.isFinite()).check(Schema.isInt()),
    coreVersion: Schema.optional(Schema.String),
  }),
  checkout: Schema.Struct({
    path: Schema.String,
    exists: Schema.Boolean,
    installed: Schema.Boolean,
    built: Schema.Boolean,
    changeId: Schema.optional(Schema.String),
    commitId: Schema.optional(Schema.String),
    description: Schema.optional(Schema.String),
    conflicts: Schema.Number.check(Schema.isFinite()).check(Schema.isInt()),
    conflictedBookmarks: Schema.Array(Schema.String),
    mainOrigin: Schema.optional(Schema.String),
    parentCommitId: Schema.optional(Schema.String),
    revisionCommitId: Schema.optional(Schema.String),
  }),
})

const remoteDiagnosticSchema = Schema.Struct({
  code: Schema.String.check(Schema.isMaxLength(128)),
  severity: Schema.Literals(['error', 'warning', 'info']),
  message: Schema.String.check(Schema.isMaxLength(2048)),
})

const remoteExecOutputSchema = Schema.Struct({
  ok: Schema.Literal(true),
  code: Schema.NullOr(Schema.Number.check(Schema.isFinite()).check(Schema.isInt())),
  stdout: Schema.String,
  stderr: Schema.String,
  timedOut: Schema.Boolean,
  durationMs: Schema.Number.check(Schema.isFinite()).check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0)),
})

const provisionPlanStepSchema = Schema.Struct({
  id: provisionStepSchema,
  title: Schema.String,
  state: Schema.Literals(['done', 'pending', 'blocked']),
  reason: Schema.String,
  commands: Schema.Array(Schema.String),
})

const provisionStepRunSchema = Schema.Struct({
  id: provisionStepSchema,
  ok: Schema.Boolean,
  state: Schema.Literals(['ran', 'failed', 'skipped', 'blocked']),
  detail: Schema.String,
  stdout: Schema.String,
  stderr: Schema.String,
  hint: Schema.optional(Schema.String),
})

const remoteRuntimeStatusSchema = Schema.Struct({
  running: Schema.Boolean,
  port: Schema.optional(Schema.Number.check(Schema.isFinite()).check(Schema.isInt())),
  pid: Schema.optional(Schema.Number.check(Schema.isFinite()).check(Schema.isInt())),
  command: Schema.optional(Schema.String),
  listening: Schema.Boolean,
  launchFiles: Schema.Array(Schema.String),
  logFile: Schema.String,
  logBytes: Schema.optional(Schema.Number.check(Schema.isFinite()).check(Schema.isInt())),
})

const checkoutRevisionSchema = Schema.Struct({
  changeId: Schema.String,
  commitId: Schema.String,
  description: Schema.String,
  conflict: Schema.Boolean,
  empty: Schema.Boolean,
})
const checkoutRevisionListSchema = Schema.Struct({ total: Schema.Number, revisions: Schema.Array(checkoutRevisionSchema) })
const checkoutWorkspaceSchema = Schema.Struct({
  name: Schema.String,
  path: Schema.optional(Schema.String),
  commitId: Schema.String,
  description: Schema.String,
  blocksSync: Schema.Boolean,
  threads: Schema.Array(Schema.Struct({ sessionId: Schema.String, title: Schema.String })),
})
const checkoutSyncResultSchema = Schema.Struct({
  ok: Schema.Boolean,
  applied: Schema.Boolean,
  status: Schema.Literals([
    'up-to-date',
    'ahead',
    'would-sync',
    'synced',
    'jj-missing',
    'no-checkout',
    'not-jj',
    'fetch-failed',
    'no-remote-bookmark',
    'stale',
    'bookmark-conflict',
    'workspace-busy',
    'unpushed-work',
    'conflicted',
    'moved',
    'failed',
  ]),
  path: Schema.String,
  bookmark: Schema.String,
  detail: Schema.String,
  recovery: Schema.Array(checkoutRecoverySchema),
  head: Schema.optional(Schema.String),
  target: Schema.optional(Schema.String),
  bookmarkState: Schema.Struct({
    name: Schema.String,
    local: Schema.Array(Schema.String),
    origin: Schema.optional(Schema.String),
    tracked: Schema.Boolean,
    conflicted: Schema.Boolean,
  }),
  incoming: checkoutRevisionListSchema,
  outgoing: checkoutRevisionListSchema,
  unpushedBookmark: checkoutRevisionListSchema,
  absorbed: Schema.Array(checkoutRevisionSchema),
  conflictFiles: Schema.Array(Schema.String),
  workspace: Schema.optional(checkoutWorkspaceSchema),
  otherWorkspaces: Schema.Array(checkoutWorkspaceSchema),
})

/** A jj bookmark name; it lands inside a revset, so anything that could end the string is refused. */
const checkoutBookmarkSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(128), Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/u))
const checkoutCommitSchema = Schema.String.check(Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u))

const remoteQuestionOptionSchema = Schema.Struct({ label: Schema.String, description: Schema.optional(Schema.String) }).pipe(SchemaFields.passthrough)
const remoteQuestionItemSchema = Schema.Struct({
  id: Schema.String,
  question: Schema.String,
  detail: Schema.optional(Schema.String),
  header: Schema.optional(Schema.String),
  options: Schema.optional(Schema.Array(remoteQuestionOptionSchema)),
  multiSelect: Schema.optional(Schema.Boolean),
  intent: Schema.optional(
    Schema.Struct({ kind: Schema.String, approve: Schema.String, callId: Schema.optional(Schema.String) }).pipe(SchemaFields.passthrough),
  ),
}).pipe(SchemaFields.passthrough)

/** The `user-questions/request` waterfall as the owning runtime forwards it. */
export const remoteQuestionWireSchema = Schema.Struct({
  questions: Schema.Array(remoteQuestionItemSchema),
  wait: Schema.optional(Schema.Struct({ callId: Schema.optional(Schema.String), timed: Schema.optional(Schema.Boolean) }).pipe(SchemaFields.passthrough)),
}).pipe(SchemaFields.passthrough)

const remoteApprovalFields = {
  toolName: Schema.String,
  callId: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  displayReason: Schema.optional(Schema.Record(Schema.String, Schema.String)),
}

/** The `approval/request` waterfall as the owning runtime forwards it. */
export const remoteApprovalWireSchema = Schema.Struct(remoteApprovalFields).pipe(SchemaFields.passthrough)

/** One request the owning runtime holds open for a human, as this Host's clients see it. */
const remoteInteractionSchema = Schema.Struct({
  id: Schema.String,
  runtimeId: Schema.String,
  sessionId: Schema.String,
  request: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal('question'),
      questions: Schema.Array(remoteQuestionItemSchema),
      callId: Schema.optional(Schema.String),
      /** How long the owner's foreground wait still has; absent for a blocking question or a runtime that refused the claim. */
      remainingMs: Schema.optional(Schema.Number),
    }),
    Schema.Struct({ kind: Schema.Literal('approval'), ...remoteApprovalFields }),
  ]),
})

const remoteQuestionAnswerSchema = Schema.Struct({
  answers: Schema.Array(
    Schema.Struct({
      id: Schema.String.check(Schema.isMaxLength(256)),
      selected: Schema.Array(Schema.String.check(Schema.isMaxLength(4096))).check(Schema.isMaxLength(64)),
      custom: Schema.optional(Schema.String.check(Schema.isMaxLength(100_000))),
    }),
  ).check(Schema.isMaxLength(64)),
})

const interactionIdSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128))

const effectMultiHostApi = defineApi({
  id: 'multi-host',
  version: 1,
  owner: '@dshfiles/multi-host',
  methods: {
    identity: method({
      input: Schema.Void,
      output: runtimeIdentitySchema,
      description: 'Identity of this DSH runtime as other hosts see it. Read-only.',
      tool: { name: 'multi_host_identity', readOnly: true, render: compactJson },
    }),
    resourceSnapshot: method({
      input: Schema.Void,
      output: resourceSnapshotSchema,
      description: 'Read CPU load and memory capacity for this DSH machine. Read-only.',
      tool: { name: 'multi_host_resource_snapshot', readOnly: true, render: compactJson },
    }),
    resourcePool: method({
      input: Schema.Void,
      output: resourcePoolSchema,
      description: 'Read resource snapshots for registered hosts and the least-pressured eligible remote destination. Read-only.',
      tool: { name: 'multi_host_resource_pool', readOnly: true, render: compactJson },
    }),
    list: method({
      input: Schema.Void,
      output: Schema.Struct({ hosts: Schema.Array(hostSummarySchema), runtimes: Schema.Array(runtimeSummarySchema) }),
      description:
        'List the machines (hosts) this DSH can run threads on and their DSH runtimes: connector, remote home, whether a connection is open, and the last error. Read-only.',
      tool: { name: 'multi_host_list', readOnly: true },
    }),
    hostUpsert: method({
      input: Schema.Struct({ id: idSchema, name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)), connector: hostConnectorSchema }),
      output: hostSummarySchema,
    }),
    hostRemove: method({
      input: Schema.Struct({ id: idSchema, removeDirectory: Schema.Boolean }),
      output: Schema.Struct({ removed: Schema.Boolean }),
      description:
        'Remove one host record, optionally deleting its directory on that machine; its threads are kept. Call only when the user asked to remove that host.',
      tool: { name: 'multi_host_remove_host', render: compactJson },
    }),
    hostSetHidden: method({
      input: Schema.Struct({ id: idSchema, hidden: Schema.Boolean }),
      output: hostSummarySchema,
      description:
        'Hide or show one host without removing it: a hidden host leaves the destination picker and its threads leave the sidebar; its runtimes, stored threads and remote data stay. Call only when the user asked to hide or show that host.',
      tool: { name: 'multi_host_set_host_hidden', render: compactJson },
    }),
    hostSetSettings: method({
      input: Schema.Struct({ id: idSchema, weight: Schema.optional(hostWeightSchema), fetchBeforeThread: Schema.optional(Schema.Boolean) }),
      output: hostSummarySchema,
      description:
        "Change one host's placement weight (1 to 10; Auto treats a weight-2 host as having twice the room) and whether a new thread there first runs jj git fetch in its folder. Call only when the user asked to change those settings.",
      tool: { name: 'multi_host_set_host_settings', render: compactJson },
    }),
    hostReorder: method({
      input: Schema.Struct({ ids: Schema.Array(idSchema).check(Schema.isMinLength(1), Schema.isMaxLength(64)) }),
      output: Schema.Struct({ hosts: Schema.Array(hostSummarySchema) }),
      description:
        'Reorder the hosts: pass every host id exactly once, in the order the picker page should list them. Call only when the user asked to reorder hosts.',
      tool: { name: 'multi_host_reorder_hosts', render: compactJson },
    }),
    sshConfigHosts: method({
      input: Schema.Void,
      output: Schema.Struct({ hosts: Schema.Struct({ aliases: Schema.Array(Schema.String), knownHosts: Schema.Array(Schema.String) }) }),
      description: 'SSH aliases from the local ssh config and known_hosts entries, as suggestions when adding a host. Read-only.',
      tool: { name: 'multi_host_ssh_hosts', readOnly: true, render: compactJson },
    }),
    discoverHomes: method({
      input: Schema.Struct({ sshTarget: sshTargetSchema }),
      output: Schema.Union([
        Schema.Struct({
          ok: Schema.Literal(true),
          homes: Schema.Array(Schema.Struct({ path: Schema.String, source: Schema.Literals(['multi-host', 'web-url']) })),
        }),
        failedSchema,
      ]),
      description: 'Look for DSH homes on a host over SSH, the way the add-host dialog does. Call only when the user asked to set that host up.',
      tool: { name: 'multi_host_find_homes', render: compactJson },
    }),
    testConnection: method({
      input: Schema.Struct({
        name: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
        sshTarget: sshTargetSchema,
        remoteHome: remoteHomeSchema,
      }),
      output: Schema.Union([
        Schema.Struct({ ok: Schema.Literal(true), steps: Schema.Array(connectionTestStepSchema), identity: runtimeIdentitySchema }),
        Schema.Struct({ ...failedSchema.fields, steps: Schema.optional(Schema.Array(connectionTestStepSchema)) }),
      ]),
      description:
        'Run the stepwise connection test for one host configuration (ssh, then runtime, then identity). Call only when the user asked to test that host.',
      tool: { name: 'multi_host_test', render: compactJson },
    }),
    saveSshHost: method({
      input: Schema.Struct({
        hostId: Schema.optional(idSchema),
        name: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
        sshTarget: sshTargetSchema,
        remoteHome: remoteHomeSchema,
      }),
      output: runtimeRegistrationSchema,
      description:
        'Add or edit an SSH host: its name, ssh target and the remote DSH home to register. Call only when the user asked to add or change that host.',
      tool: { name: 'multi_host_save_ssh_host', render: compactJson },
    }),
    linkStatus: method({
      input: Schema.Void,
      output: Schema.Union([Schema.Struct({ ok: Schema.Literal(true), status: linkStatusSchema }), failedSchema]),
      description:
        "This machine's link gateway: whether linking is on, where it listens, the URLs another machine pairs with, how many machines are linked, and why it is not listening. Read-only.",
      tool: { name: 'multi_host_link_status', readOnly: true, render: compactJson },
    }),
    linkConfigure: method({
      input: Schema.Struct({
        enabled: Schema.optional(Schema.Boolean),
        listen: Schema.optional(linkListenSchema),
        port: Schema.optional(linkPortSchema),
        advertiseUrl: Schema.optional(Schema.NullOr(linkUrlSchema)),
      }),
      output: Schema.Union([Schema.Struct({ ok: Schema.Literal(true), status: linkStatusSchema }), failedSchema]),
      description:
        "Turn this machine's link gateway on or off and choose where it listens: 'tailscale' (this machine's Tailscale address, the default), 'loopback' (behind tailscale serve or a reverse proxy, with advertiseUrl naming the public origin) or 'all' (every interface; plain HTTP on a LAN). advertiseUrl null clears it. Linked machines can run threads here. Call only when the user asked to change linking.",
      tool: { name: 'multi_host_link_configure', render: compactJson },
    }),
    linkOffer: method({
      input: Schema.Void,
      output: Schema.Union([
        Schema.Struct({
          ok: Schema.Literal(true),
          code: Schema.String,
          expiresAt: SchemaFields.dateTimeString,
          urls: Schema.Array(Schema.String),
          pairingLinks: Schema.Array(Schema.String),
        }),
        failedSchema,
      ]),
      description:
        'Make a single-use pairing code (valid ten minutes) another machine redeems to link to this one, with the pairing links that carry it. Anyone holding the code can link a machine until it expires. Call only when the user asked to pair or link a machine.',
      tool: { name: 'multi_host_link_offer', render: compactJson },
    }),
    linkPeers: method({
      input: Schema.Void,
      output: Schema.Union([Schema.Struct({ ok: Schema.Literal(true), peers: Schema.Array(linkPeerSummarySchema) }), failedSchema]),
      description: 'The machines linked to this one: each may run threads here until it is unlinked. Read-only.',
      tool: { name: 'multi_host_link_peers', readOnly: true, render: compactJson },
    }),
    linkRevoke: method({
      input: Schema.Struct({ peerId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)), confirm: Schema.Literal(true) }),
      output: Schema.Union([Schema.Struct({ ok: Schema.Literal(true), peer: linkPeerSummarySchema }), failedSchema]),
      description:
        'Unlink one machine: its credential stops working and its open connections close at once. It must pair again with a new code to come back. Pass confirm: true. Call only when the user asked to unlink that machine.',
      tool: { name: 'multi_host_link_revoke', render: compactJson },
    }),
    linkPair: method({
      input: Schema.Struct({
        /** A pairing link `<origin>/link#code=…`, or an origin with `code`. */
        link: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(600)),
        code: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
        name: Schema.optional(Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(120))),
        /** Ask the other machine to pair back, so its agents can run threads here too. */
        linkBack: Schema.optional(Schema.Boolean),
        /** Accept a plain-HTTP link outside Tailscale and loopback, where the credential crosses the network unencrypted. */
        allowPlainHttp: Schema.optional(Schema.Boolean),
      }),
      output: Schema.Union([
        Schema.Struct({ ok: Schema.Literal(true), runtime: runtimeSummarySchema, linkBack: Schema.optional(linkBackSchema) }),
        failedSchema,
      ]),
      description:
        "Pair with another machine using the pairing link or URL and code it shows (Hosts → Link this machine, or multi_host_link_offer there), without SSH. The machine becomes a host here, so threads and multi_host_delegate can run on it. linkBack: true also asks it to pair with this machine, so its agents can run threads here; this machine's linking must be on. Call only when the user asked to pair or link machines.",
      tool: { name: 'multi_host_link_pair', render: compactJson },
    }),
    linkBack: method({
      input: Schema.Struct({ runtimeId: idSchema, allowPlainHttp: Schema.optional(Schema.Boolean) }),
      output: linkBackSchema,
      description:
        "Link an existing host back to this machine, SSH or paired: this machine makes a pairing code and the host redeems it, so the host's agents can run threads here. This machine's linking must be on and its link URL reachable from the host. Call only when the user asked to link that host back.",
      tool: { name: 'multi_host_link_back', render: compactJson },
    }),
    runtimeUpsert: method({
      input: Schema.Struct({
        hostId: idSchema,
        name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
        locator: runtimeLocatorSchema,
      }),
      output: runtimeRegistrationSchema,
    }),
    runtimeStatus: method({
      input: Schema.Struct({ runtimeId: idSchema }),
      output: runtimeStatusSchema,
      description:
        'Connection state of one remote DSH runtime: whether a connection is open, the last error, and when it was last seen. A cold or stale result returns immediately while one coalesced background refresh runs. Read-only.',
      tool: { name: 'multi_host_status', readOnly: true, render: compactJson },
    }),
    projectOrigins: method({
      input: projectOriginsInputSchema,
      output: projectOriginsOutputSchema,
      description:
        'Read the Git origin URL for local project paths and paths on registered remote runtimes, in bounded batches. A remote host slower than 1.5 s answers null with pending: true while its read finishes into the cache; ask again. Read-only.',
      tool: { name: 'multi_host_project_origins', readOnly: true, render: compactJson },
    }),
    /** Connect if needed and round-trip once; the chip menu shows the latency as the host's status. */
    runtimePing: method({
      input: Schema.Struct({ runtimeId: idSchema }),
      output: Schema.Union([
        Schema.Struct({ ok: Schema.Literal(true), ms: Schema.Number.check(Schema.isFinite()).check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0)) }),
        failedSchema,
      ]),
    }),
    runtimeReconnect: method({
      input: Schema.Struct({ runtimeId: idSchema }),
      output: Schema.Union([Schema.Struct({ ok: Schema.Literal(true) }), failedSchema]),
      description: 'Drop and reopen the pooled connection to one remote runtime. Call only when the user asked to reconnect it.',
      tool: { name: 'multi_host_reconnect', render: compactJson },
    }),
    /** This runtime's own folders; a manager calls it on a remote runtime to browse that machine. */
    listDirectory: method({
      input: Schema.Struct({ path: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096))) }),
      output: directoryListingSchema,
    }),
    createDirectory: method({
      input: Schema.Struct({
        path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
        name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255)),
      }),
      output: Schema.Struct({ path: Schema.String }),
    }),
    runtimeCreateDirectory: method({
      input: Schema.Struct({
        runtimeId: idSchema,
        path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
        name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255)),
      }),
      output: Schema.Union([Schema.Struct({ ok: Schema.Literal(true), path: Schema.String }), failedSchema]),
      description: 'Create one folder on a remote runtime. Call only when the user asked to create that folder.',
      tool: { name: 'multi_host_mkdir', render: compactJson },
    }),
    /** Register a folder as a workspace on the runtime, so its jj-integration can describe and isolate it. */
    runtimeOpenFolder: method({
      input: Schema.Struct({ runtimeId: idSchema, path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)) }),
      output: Schema.Union([Schema.Struct({ ok: Schema.Literal(true), workspaceId: Schema.String, path: Schema.String }), failedSchema]),
      description:
        'Register a folder on a remote runtime as a workspace, so the remote jj-integration can describe and isolate it. Call only when the user asked to open that folder there.',
      tool: { name: 'multi_host_open_folder', render: compactJson },
    }),
    localProjectFiles: method({
      input: Schema.Struct({ path: localProjectPathSchema, includeIgnored: Schema.optional(Schema.Boolean) }),
      output: Schema.Union([
        Schema.Struct({
          ok: Schema.Literal(true),
          root: Schema.String,
          files: Schema.Array(
            Schema.Struct({
              path: Schema.String,
              bytes: Schema.Number.check(Schema.isFinite()).check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0)),
              ignored: Schema.Boolean,
              copyable: Schema.Boolean,
              copyReason: Schema.optional(Schema.Literals(['potential-secret', 'too-large'])),
            }),
          ),
          truncated: Schema.Boolean,
        }),
        failedSchema,
      ]),
      description:
        'List untracked files under one local Git project without reading contents. Ignored files appear only when includeIgnored is explicitly true; credential-like paths are marked non-copyable. Read-only.',

      tool: { name: 'multi_host_local_project_files', readOnly: true, render: compactJson },
    }),
    runtimeCloneProject: method({
      input: cloneProjectInputEffectSchema,
      output: Schema.Union([
        Schema.Struct({
          ok: Schema.Literal(true),
          workspaceId: Schema.String,
          path: Schema.String,
          copiedFileCount: Schema.optional(Schema.Number.check(Schema.isFinite()).check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0))),
          copyWarning: Schema.optional(Schema.String.check(Schema.isMaxLength(2048))),
        }),
        failedSchema,
      ]),
      description:
        'Clone a Git repository to one remote host and register the clone as a project workspace. Optionally copy individually selected local files; ignored files require includeIgnored: true, no file is selected automatically, and credential-like paths are blocked. Call only when the user asked to clone there.',
      tool: { name: 'multi_host_clone_project', render: compactJson },
    }),
    runtimeBrowse: method({
      input: Schema.Struct({ runtimeId: idSchema, path: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096))) }),
      output: Schema.Union([Schema.Struct({ ...directoryListingSchema.fields, ok: Schema.Literal(true) }), failedSchema]),
      description: 'List folders on a remote runtime at one path (default: the runtime home), for choosing where a remote thread runs. Read-only.',
      tool: { name: 'multi_host_browse', readOnly: true, render: compactJson },
    }),
    runtimePluginCall: method({
      input: Schema.Struct({ runtimeId: idSchema, method: remotePluginMethodSchema, input: jsonValueSchema }),
      output: Schema.Union([Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }), failedSchema]),
    }),
    runtimePeerRead: method({
      input: Schema.Struct({ runtimeId: idSchema, call: remotePeerReadCallSchema, input: jsonValueSchema }),
      output: Schema.Union([Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }), failedSchema]),
      description:
        "Call one allowlisted read-only plugin method (such as the backlog's peer replication reads) on a remote runtime and return its value, or the remote failure code. A failed read is retried once on a fresh connection. Not an agent tool.",
    }),
    runtimeModels: method({
      input: Schema.Struct({ runtimeId: idSchema }),
      output: Schema.Union([
        Schema.Struct({
          ok: Schema.Literal(true),
          default: Schema.NullOr(modelSelectionSchema),
          routableProviders: Schema.Array(Schema.String),
          groups: Schema.Array(modelCatalogGroupSchema),
          failures: Schema.Array(modelCatalogFailureSchema),
        }),
        failedSchema,
      ]),
      description:
        "The provider-grouped model catalog of one remote runtime, including adapter reasoning efforts, so remote thread composers can use that Host's model choices. Read-only.",
      tool: { name: 'multi_host_models', readOnly: true, render: compactJson },
    }),
    sessionRuntime: method({
      input: Schema.Struct({ sessionId: brandedSessionIdSchema }),
      output: Schema.Union([Schema.Struct({ ok: Schema.Literal(true), runtimeId: Schema.NullOr(idSchema) }), failedSchema]),
      description: 'Return the known runtime for a Session already claimed by a source, or null when no runtime is known.',
    }),
    sessionInteractions: method({
      input: Schema.Struct({ sessionId: Schema.optional(sessionIdSchema) }),
      output: Schema.Union([Schema.Struct({ ok: Schema.Literal(true), interactions: Schema.Array(remoteInteractionSchema) }), failedSchema]),
      description:
        'Questions and approvals remote threads are waiting on right now, read from the runtimes this Host is following. A thread that is not open here may hold more on its own host. Read-only.',
      tool: { name: 'multi_host_session_interactions', readOnly: true, render: compactJson },
    }),
    sessionQuestionAnswer: method({
      input: Schema.Struct({
        sessionId: sessionIdSchema,
        /** A question the agent is still waiting on, by the id `sessionInteractions` lists. */
        interactionId: Schema.optional(interactionIdSchema),
        /** A question that outlived its wait, by the tool call of its projection row. */
        callId: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))),
        answer: remoteQuestionAnswerSchema,
      }),
      output: Schema.Union([Schema.Struct({ ok: Schema.Literal(true), accepted: Schema.Boolean }), failedSchema]),
      description:
        'Answer one question on a remote thread with one answer per question, on the runtime that owns the thread. Call only when the user asked you to give that answer; never choose one yourself.',
      tool: {
        name: 'multi_host_answer_question',
        description:
          'Relay a user-supplied answer to an open question on a remote thread by its interactionId. Call only when the user asked you to give that answer; never choose one yourself. Continued questions, plan reviews and approvals must be answered by the human on the question card.',
        render: compactJson,
      },
    }),
    sessionQuestionDecline: method({
      input: Schema.Struct({ sessionId: sessionIdSchema, interactionId: interactionIdSchema, reason: Schema.Literals(['cancelled', 'timed-out']) }),
      output: Schema.Union([Schema.Struct({ ok: Schema.Literal(true) }), failedSchema]),
      description:
        'End one waiting question on a remote thread without answering it. Not an agent tool: the card calls it when the person cancels or the countdown ends.',
    }),
    /** Deliberately no agent tool: an approval is the human's decision (plans/dsh-host-gaps.md row 41). */
    sessionApprovalDecide: method({
      input: Schema.Struct({ sessionId: sessionIdSchema, interactionId: interactionIdSchema, outcome: Schema.Literals(['allowed-once', 'rejected']) }),
      output: Schema.Union([Schema.Struct({ ok: Schema.Literal(true) }), failedSchema]),
      description: 'Send one human approval decision to the runtime that owns the thread. Not an agent tool: only the approval panel calls it.',
    }),
    sessionJjRepositories: method({
      input: Schema.Struct({ sessionId: sessionIdSchema }),
      output: Schema.Union([Schema.Struct({ ok: Schema.Literal(true), repositories: jjRepositoriesEffectSchema }), failedSchema]),
      description: 'Read JJ repository and thread-workspace status from the runtime that owns this mirrored Session. Read-only.',
      tool: { name: 'multi_host_session_jj_repositories', readOnly: true, render: compactJson },
    }),
    sessionJjCall: method({
      input: Schema.Struct({ sessionId: sessionIdSchema, method: sessionJjMethodSchema, input: jsonValueSchema }),
      output: Schema.Union([Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }), failedSchema]),
      description:
        "Run one JJ thread action in a remote thread's own folder, on the runtime that owns the thread: threadAt and integrationProgress read it; land, queueLand, cancelQueuedLand and discard change it (discard needs an explicit force, and force: true abandons unlanded work). Call only when the user asked for that action.",
      tool: { name: 'multi_host_session_jj', render: compactJson },
    }),
    remoteRepositories: method({
      input: Schema.Struct({}),
      output: Schema.Struct({
        hosts: Schema.Array(
          Schema.Struct({
            runtimeId: Schema.String,
            hostName: Schema.String,
            refreshing: Schema.Boolean,
            repositories: jjRepositoriesEffectSchema.fields.repositories,
          }),
        ),
        unreachable: Schema.Array(Schema.String),
      }),
      description:
        'The thread workspaces of every visible remote host, limited to threads recorded on this DSH, plus the hosts that did not answer. Read-only.',
      tool: { name: 'multi_host_land_repositories', readOnly: true, render: compactJson },
    }),
    sessionRepositoryCall: method({
      input: Schema.Struct({
        sessionId: sessionIdSchema,
        api: Schema.Literals(['jujutsu', 'jujutsu-composer']),
        method: sessionRepositoryMethodSchema,
        input: jsonValueSchema,
      }),
      output: Schema.Union([Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }), failedSchema]),
      description:
        "Read or change a remote thread's own repository on the runtime that owns it: revision graph, details, diffs and composer context, or a prepared jujutsu action. The call must name the thread's folder or the repository id it resolves to. Reads are safe. confirm and openRepository change the repository: Call only when the user asked for that action.",
      tool: { name: 'multi_host_session_repository', render: compactJson },
    }),
    runtimeFileReferences: method({
      input: Schema.Struct({ runtimeId: idSchema, sessionId: sessionIdSchema, query: Schema.String.check(Schema.isMaxLength(4096)) }),
      output: Schema.Union([Schema.Struct({ ok: Schema.Literal(true), candidates: fileReferenceCandidatesSchema }), failedSchema]),
      description: 'List file and directory mentions for one remote Session cwd. Read-only.',
      tool: { name: 'multi_host_file_references', readOnly: true, render: compactJson },
    }),
    sessionUploadFile: method({
      input: Schema.Struct({
        runtimeId: idSchema,
        sessionId: brandedSessionIdSchema,
        data: encodedFileDataSchema,
        name: Schema.optional(Schema.String.check(Schema.isMaxLength(1024))),
      }),
      output: Schema.Union([Schema.Struct({ ok: Schema.Literal(true), value: fileUploadValueSchema }), failedSchema]),
      description: 'Stage one file attachment up to 24 MB for a remote Session. This is a non-replayable mutation.',
    }),
    threadCreate: method({
      input: Schema.Struct({ runtimeId: idSchema, cwd: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)) }),
      output: Schema.Union([
        Schema.Struct({ ok: Schema.Literal(true), sessionId: sessionIdSchema }),
        Schema.Struct({ ...failedSchema.fields, sessionId: Schema.optional(sessionIdSchema) }),
      ]),
      description:
        'Create an empty thread on one remote runtime and open it in the native chat composer. Call only when the user asked to start a thread on that machine.',
      tool: { name: 'multi_host_create_thread', render: compactJson },
    }),
    threadStart: method({
      input: Schema.Struct({
        runtimeId: idSchema,
        cwd: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
        text: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(100_000)),
        agentPreset: Schema.optional(Schema.String.check(Schema.isMaxLength(128))),
        model: Schema.optional(modelSelectionSchema),
      }),
      output: Schema.Union([
        Schema.Struct({ ok: Schema.Literal(true), sessionId: sessionIdSchema, fetch: Schema.optional(fetchBeforeThreadSchema) }),
        Schema.Struct({ ...failedSchema.fields, sessionId: Schema.optional(sessionIdSchema) }),
      ]),
      description:
        'Start a thread on one remote runtime: its directory, the first message, and optionally an agent preset and model. Call only when the user asked to start a thread on that machine.',
      tool: { name: 'multi_host_start_thread', render: compactJson },
    }),
    delegate: method({
      input: Schema.Struct({
        runtimeId: Schema.optional(idSchema),
        cwd: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
        text: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(100_000)),
        agentPreset: Schema.optional(Schema.String.check(Schema.isMaxLength(128))),
        model: Schema.optional(modelSelectionSchema),
        waitSeconds: Schema.Number.check(Schema.isFinite())
          .check(Schema.isInt())
          .check(Schema.isGreaterThanOrEqualTo(10))
          .check(Schema.isLessThanOrEqualTo(3600))
          .pipe(Schema.withDecodingDefault(Effect.succeed(600))),
      }),
      output: Schema.Union([
        Schema.Struct({
          ok: Schema.Literal(true),
          runtimeId: idSchema,
          sessionId: sessionIdSchema,
          status: Schema.Literals(['finished', 'failed', 'waiting', 'running']),
          answer: Schema.optional(Schema.String),
          detail: Schema.optional(Schema.String),
          waiting: Schema.optional(transcriptWaitingSchema),
        }),
        Schema.Struct({ ...failedSchema.fields, sessionId: Schema.optional(sessionIdSchema) }),
      ]),
      description:
        'Run a task as a thread on another machine and wait for its answer, like a subagent on that host: give the remote directory and the full task. Without runtimeId, Auto picks the least-loaded visible SSH host. Returns the final assistant text when the turn finishes; status waiting when the remote agent asks a question (answer it on the host), running with the sessionId to follow with multi_host_thread_transcript when waitSeconds (default 600) runs out. Cancelling the call stops the remote turn. Call only when the user asked for work on another machine.',
      tool: { name: 'multi_host_delegate', render: compactJson },
    }),
    /** The latest messages of a remote thread, reduced to text, for the local remote-thread view. */
    threadTranscript: method({
      input: Schema.Struct({
        runtimeId: idSchema,
        sessionId: sessionIdSchema,
        maxMessages: Schema.optional(
          Schema.Number.check(Schema.isFinite()).check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(1)).check(Schema.isLessThanOrEqualTo(200)),
        ),
      }),
      output: Schema.Union([
        Schema.Struct({
          ok: Schema.Literal(true),
          cursor: Schema.Number.check(Schema.isFinite()).check(Schema.isInt()),
          cwd: Schema.optional(Schema.String),
          title: Schema.optional(Schema.String),
          running: Schema.Boolean,
          model: Schema.optional(modelSelectionSchema),
          waiting: Schema.optional(transcriptWaitingSchema),
          entries: Schema.Array(transcriptEntrySchema),
        }),
        failedSchema,
      ]),
      description: 'The latest messages of one remote thread, reduced to text, with its cursor, directory, title, running state and model. Read-only.',
      tool: { name: 'multi_host_thread_transcript', readOnly: true, render: compactJson },
    }),
    threadList: method({
      input: Schema.Void,
      output: Schema.Struct({ threads: Schema.Array(remoteThreadSchema) }),
      description: 'Every thread this DSH started on remote runtimes, with its host, Session, title and state. Read-only.',
      tool: { name: 'multi_host_threads', readOnly: true, render: compactJson },
    }),
    threadForget: method({
      input: Schema.Struct({ runtimeId: idSchema, sessionId: Schema.optional(sessionIdSchema) }),
      output: Schema.Struct({ removed: Schema.Number.check(Schema.isFinite()).check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0)) }),
      description:
        'Forget the local records of remote threads (one Session, or every thread on a runtime). The remote threads keep running. Call only when the user asked to forget them.',
      tool: { name: 'multi_host_forget_thread', render: compactJson },
    }),
    /** Reply on one remote thread. Steer when it is running, otherwise queue. */
    threadReply: method({
      input: Schema.Struct({
        runtimeId: idSchema,
        sessionId: sessionIdSchema,
        text: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(100_000)),
        steer: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
      }),
      output: Schema.Union([Schema.Struct({ ok: Schema.Literal(true) }), failedSchema]),
      description:
        'Send a message to one thread running on another machine: it queues the message, or steers the running turn when steer is true. Call only when the user asked to reply on that thread.',
      tool: {
        name: 'multi_host_thread_reply',
        render: output => (output.ok ? 'Sent to the remote thread.' : `Failed: ${output.message}`),
      },
    }),
    /** Stop one remote thread through the same cancel path the local Stop uses. */
    threadStop: method({
      input: Schema.Struct({ runtimeId: idSchema, sessionId: sessionIdSchema }),
      output: Schema.Union([Schema.Struct({ ok: Schema.Literal(true) }), failedSchema]),
      description:
        'Stop the running turn of one thread on another machine, through the same cancel path its Stop button uses. Call only when the user asked to stop that thread.',
      tool: {
        name: 'multi_host_thread_stop',
        render: output => (output.ok ? 'Asked the remote thread to stop.' : `Failed: ${output.message}`),
      },
    }),
    /** Archive on the runtime that owns the Session, then report its archived set so the sidebar can move the row. */
    threadArchive: method({
      input: Schema.Struct({ runtimeId: idSchema, sessionId: sessionIdSchema }),
      output: Schema.Union([
        Schema.Struct({ ok: Schema.Literal(true), archivedSessionIds: Schema.Array(sessionIdSchema).check(Schema.isMaxLength(10_000)) }),
        failedSchema,
      ]),
      description:
        'Archive one thread on the runtime that owns it, through the same reversible Workspace API its own sidebar uses; the thread leaves the sidebar until restored. Refused while its turn runs: stop it first. Call only when the user asked to archive that thread.',
      tool: {
        name: 'multi_host_thread_archive',
        render: output => (output.ok ? `Archived the remote thread; ${output.archivedSessionIds.length} archived there.` : `Failed: ${output.message}`),
      },
    }),
    threadUnarchive: method({
      input: Schema.Struct({ runtimeId: idSchema, sessionId: sessionIdSchema }),
      output: Schema.Union([
        Schema.Struct({ ok: Schema.Literal(true), archivedSessionIds: Schema.Array(sessionIdSchema).check(Schema.isMaxLength(10_000)) }),
        failedSchema,
      ]),
      description:
        'Restore one archived thread on the runtime that owns it, through the same reversible Workspace API its own sidebar uses. Call only when the user asked to restore that thread.',
      tool: {
        name: 'multi_host_thread_unarchive',
        render: output => (output.ok ? `Restored the remote thread; ${output.archivedSessionIds.length} still archived there.` : `Failed: ${output.message}`),
      },
    }),

    remoteExec: method({
      input: Schema.Struct({
        sshTarget: sshTargetSchema,
        command: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(2000)),
        cwd: Schema.optional(remotePathSchema),
        timeoutMs: Schema.Number.check(Schema.isFinite())
          .check(Schema.isInt())
          .check(Schema.isGreaterThanOrEqualTo(1000))
          .check(Schema.isLessThanOrEqualTo(120_000))
          .pipe(Schema.withDecodingDefault(Effect.succeed(30_000))),
      }),
      output: Schema.Union([remoteExecOutputSchema, failedSchema]),
      description:
        'Run one bounded command on an SSH host and return its exit code, stdout and stderr (120 s at most). Call only when the user asked to run something on that machine.',
      tool: { name: 'multi_host_exec', render: compactJson },
    }),
    doctor: method({
      input: Schema.Struct({
        sshTarget: sshTargetSchema,
        profile: profileNameSchema.pipe(Schema.withDecodingDefault(Effect.succeed('web'))),
        checkoutPath: Schema.optional(remotePathSchema),
        dshVersion: Schema.optional(semanticVersionSchema),
      }),
      output: Schema.Union([
        Schema.Struct({ ok: Schema.Literal(true), facts: remoteFactsSchema, diagnostics: Schema.Array(remoteDiagnosticSchema) }),
        failedSchema,
      ]),
      description:
        'Report what one SSH host has for DSH: node (and whether it is the Nix build DSH cannot boot), fnm, jj, pnpm, dsh, profile core version, checkout revision and any running runtime, plus the diagnostics worth acting on. Read-only.',
      tool: { name: 'multi_host_doctor', readOnly: true, render: compactJson },
    }),
    provision: method({
      input: Schema.Struct({
        sshTarget: sshTargetSchema,
        remoteHome: remoteHomeSchema,
        checkoutPath: Schema.optional(remotePathSchema),
        profile: profileNameSchema.pipe(Schema.withDecodingDefault(Effect.succeed('web'))),
        repository: repositorySchema,
        revision: Schema.optional(Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(128))),
        dshVersion: semanticVersionSchema,
        nodeVersion: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(32)).pipe(Schema.withDecodingDefault(Effect.succeed('22.23.3'))),
        steps: Schema.Array(provisionStepSchema)
          .check(Schema.isMinLength(1))
          .pipe(Schema.withDecodingDefault(Effect.succeed(['node', 'checkout', 'install', 'build', 'cli', 'profile', 'runtime']))),
        confirm: Schema.Literals(['all', 'next']).pipe(Schema.withDecodingDefault(Effect.succeed('next'))),
        dryRun: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
      }),
      output: Schema.Union([
        Schema.Struct({
          ok: Schema.Literal(true),
          plan: Schema.Array(provisionPlanStepSchema),
          executed: Schema.Array(provisionStepRunSchema),
          remaining: Schema.Array(provisionStepSchema),
        }),
        failedSchema,
      ]),
      description:
        'Install and start DSH on an SSH host: official Node through fnm, the dshfiles checkout, its dependencies and build, the dsh CLI, the web profile and a headless runtime. dryRun only plans. confirm "next" (default) runs one step per call, so each step is its own opt-in; "all" runs every named step. Call only when the user asked to provision that machine.',
      tool: { name: 'multi_host_provision', render: compactJson },
    }),
    remoteRuntimeStatus: method({
      input: Schema.Struct({ sshTarget: sshTargetSchema, remoteHome: Schema.optional(remoteHomeSchema) }),
      output: Schema.Union([Schema.Struct({ ok: Schema.Literal(true), status: remoteRuntimeStatusSchema }), failedSchema]),
      description: 'Whether a DSH runtime answers on one SSH host: its launch file, port, pid, process command and log size. Read-only.',
      tool: { name: 'multi_host_runtime_status', readOnly: true, render: compactJson },
    }),
    runtimeControl: method({
      input: Schema.Struct({
        sshTarget: sshTargetSchema,
        remoteHome: Schema.optional(remoteHomeSchema),
        action: Schema.Literals(['start', 'stop']),
        checkoutPath: Schema.optional(remotePathSchema),
        profile: profileNameSchema.pipe(Schema.withDecodingDefault(Effect.succeed('web'))),
      }),
      output: Schema.Union([
        Schema.Struct({ ok: Schema.Literal(true), action: Schema.Literals(['start', 'stop']), detail: Schema.String, status: remoteRuntimeStatusSchema }),
        failedSchema,
      ]),
      description:
        'Start or stop the headless DSH runtime on one SSH host (start uses an official Node build and a free loopback port; stop refuses a process that is not that machine DSH web). Call only when the user asked to start or stop it.',
      tool: { name: 'multi_host_runtime_control', render: compactJson },
    }),
    runtimeLogs: method({
      input: Schema.Struct({
        sshTarget: sshTargetSchema,
        remoteHome: Schema.optional(remoteHomeSchema),
        lines: Schema.Number.check(Schema.isFinite())
          .check(Schema.isInt())
          .check(Schema.isGreaterThanOrEqualTo(1))
          .check(Schema.isLessThanOrEqualTo(400))
          .pipe(Schema.withDecodingDefault(Effect.succeed(200))),
      }),
      output: Schema.Union([Schema.Struct({ ok: Schema.Literal(true), logFile: Schema.String, tail: Schema.String }), failedSchema]),
      description: 'Read the tail of the headless DSH runtime log on one SSH host (400 lines at most). Read-only.',
      tool: { name: 'multi_host_runtime_logs', readOnly: true, render: compactJson },
    }),
    checkoutSync: method({
      input: Schema.Struct({
        sshTarget: sshTargetSchema,
        path: remotePathSchema,
        bookmark: checkoutBookmarkSchema.pipe(Schema.withDecodingDefault(Effect.succeed('main'))),
        apply: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
        expectedHead: Schema.optional(checkoutCommitSchema),
        expectedTarget: Schema.optional(checkoutCommitSchema),
      }),
      output: Schema.Union([checkoutSyncResultSchema, failedSchema]),
      description:
        'Sync one jj checkout on an SSH host with <bookmark>@origin. Without apply it fetches (which moves remote bookmarks only), simulates the rebase and reports the incoming and outgoing revisions, the bookmark state, which workspace this is, the others that share the repository, and the recovery commands for that host; no file changes. With apply it rebases, keeping undescribed local edits. It never pushes and never moves a bookmark. Described work origin lacks, a conflict, a conflicted bookmark, a stale working copy or another workspace built on these revisions refuses the sync and leaves the checkout as it was. Pass the head and target of the report as expectedHead and expectedTarget to refuse when the checkout moved since. Call only when the user asked to check or update that checkout.',
      tool: { name: 'multi_host_checkout_sync', render: compactJson },
    }),
    hostUpdate: method({
      input: Schema.Struct({
        hostId: idSchema,
        bookmark: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(128)).pipe(Schema.withDecodingDefault(Effect.succeed('main'))),
        apply: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
      }),
      output: Schema.Union([hostUpdateResultSchema, failedSchema]),
      description:
        "Bring one SSH host's dshfiles checkout onto the bookmark from origin: fetch, then its own dshx checkout sync rebases, installs and rebuilds what changed, and reports whether that host needs a restart. It never restarts the host. Without apply it reports what would change. Call only when the user asked to update that host.",
      tool: { name: 'multi_host_update', render: compactJson },
    }),
    runtimeCall: method({
      input: Schema.Struct({ runtimeId: idSchema, request: nativeRpcSchema }),
      output: nativeRpcResultSchema,
    }),
    sessionCursor: method({
      input: Schema.Struct({ runtimeId: idSchema, sessionId: Schema.String.check(Schema.isMinLength(1)) }),
      output: Schema.Struct({
        cursor: Schema.Number.check(Schema.isFinite())
          .check(Schema.isInt())
          .check(Schema.isBetween({ minimum: -Number.MAX_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER }))
          .check(Schema.isGreaterThanOrEqualTo(-1)),
      }),
    }),
    runtimeOpenView: method({
      input: Schema.Struct({ runtimeId: idSchema, sessionId: Schema.optional(sessionIdSchema) }),
      output: Schema.Struct({
        leaseId: Schema.String.check(Schema.isUUID()),
        launchUrl: SchemaFields.urlString,
        threadUrl: Schema.optional(SchemaFields.urlString),
      }),
    }),
    runtimeCloseView: method({
      input: Schema.Struct({ leaseId: Schema.String.check(Schema.isUUID()) }),
      output: Schema.Struct({ closed: Schema.Boolean }),
    }),
    runtimeRemove: method({
      input: Schema.Struct({ runtimeId: idSchema }),
      output: Schema.Struct({ removed: Schema.Boolean }),
      description: 'Remove one runtime registration from a host. Call only when the user asked to remove it.',
      tool: { name: 'multi_host_remove_runtime', render: compactJson },
    }),
  },
  events: {
    interactionsChanged: event({
      schema: Schema.Struct({}),
      description: 'What remote threads are waiting on changed. Read sessionInteractions again.',
    }),
    inventoryChanged: event({
      schema: Schema.Struct({}),
      description: 'A host, a runtime, a runtime connection or a thread started here changed. Read list and threadList again.',
    }),
  },
})

export type EffectMultiHostApi = typeof effectMultiHostApi
export const multiHostApi = effectMultiHostApi

export type HostSummary = Schema.Schema.Type<typeof hostSummarySchema>
export type ConnectionTestStep = Schema.Schema.Type<typeof connectionTestStepSchema>
export type RemoteThreadSummary = Schema.Schema.Type<typeof remoteThreadSchema>
export type DirectoryListing = Schema.Schema.Type<typeof directoryListingSchema>
export type TranscriptEntry = Schema.Schema.Type<typeof transcriptEntrySchema>
export type TranscriptWaiting = Schema.Schema.Type<typeof transcriptWaitingSchema>
export type ModelSelection = Schema.Schema.Type<typeof modelSelectionSchema>
export type RemoteInteraction = Schema.Schema.Type<typeof remoteInteractionSchema>
export type RemoteQuestionAnswer = Schema.Schema.Type<typeof remoteQuestionAnswerSchema>
export type RuntimeSummary = Schema.Schema.Type<typeof runtimeSummarySchema>
export type WorkspaceSummary = Schema.Schema.Type<typeof workspaceSchema>
export type SessionSummary = Schema.Schema.Type<typeof sessionSchema>
export type RuntimeStatus = Schema.Schema.Type<typeof runtimeStatusSchema>
export type ResourceSnapshot = Schema.Schema.Type<typeof resourceSnapshotSchema>
export type ResourceProbe = Schema.Schema.Type<typeof resourceProbeSchema>
export type ResourcePoolEntry = Schema.Schema.Type<typeof resourcePoolEntrySchema>
export type ResourceSelection = Schema.Schema.Type<typeof resourceSelectionSchema>
export type ResourcePool = Schema.Schema.Type<typeof resourcePoolSchema>
export type NativeRpcRequest = Schema.Schema.Type<typeof nativeRpcSchema>
export type NativeRpcResult = Schema.Schema.Type<typeof nativeRpcResultSchema>
