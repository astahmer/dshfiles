import { Schema } from 'effect'

/** Session admission owns placement intent; VCS providers implement isolation, never conversation policy. */
export class ThreadPlacement {
  static readonly intent = Schema.Union([
    Schema.Struct({ kind: Schema.Literal('existing') }),
    Schema.Struct({ kind: Schema.Literal('isolated'), base: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))) }),
  ])
  static readonly result = Schema.Union([
    Schema.Struct({ kind: Schema.Literal('ready'), workspaceId: Schema.NullOr(Schema.String), isolated: Schema.Boolean }),
    Schema.Struct({
      kind: Schema.Literal('blocked'),
      reason: Schema.Literals(['project-unavailable', 'provider-unavailable', 'destination-refused']),
      message: Schema.String,
    }),
  ])
}
export type ThreadPlacementIntent = typeof ThreadPlacement.intent.Type
export type ThreadPlacementResult = typeof ThreadPlacement.result.Type
