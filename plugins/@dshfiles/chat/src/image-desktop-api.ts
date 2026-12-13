import { defineApi, method } from '@dshfiles/dshx/api'
import * as Schema from 'effect/Schema'

const sessionId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))
const receipt = Schema.String.check(Schema.isMaxLength(64))
const source = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal('read-image'),
    resultSeq: Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })),
  }),
  Schema.Struct({ kind: Schema.Literal('file-link'), path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)) }),
])
export type CurrentImageSource = typeof source.Type
export const CURRENT_IMAGE_LIMIT = 704 * 1024
const raster = Schema.Literals(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const preview = Schema.Union([
  Schema.Struct({
    status: Schema.Literal('available'),
    receipt,
    image: Schema.optional(Schema.Struct({ mime: raster, base64: Schema.String.check(Schema.isMaxLength(Math.ceil(CURRENT_IMAGE_LIMIT / 3) * 4)) })),
  }),
  Schema.Struct({ status: Schema.Literals(['remote', 'no-original', 'too-large']) }),
])
export type CurrentImagePreview = typeof preview.Type
const target = Schema.Struct({ sessionId, receipt })
export type ImageDesktopTarget = typeof target.Type
const availability = Schema.Union([
  Schema.Struct({ status: Schema.Literal('available'), application: Schema.NullOr(Schema.String), stamp: Schema.String }),
  Schema.Struct({ status: Schema.Literals(['remote', 'no-desktop', 'no-original']) }),
])
const action = Schema.Literals(['open', 'reveal'])
export type ImageDesktopAction = typeof action.Type
export const IMAGE_DESKTOP_TOOL = 'chat_image_desktop_action'

export const imageDesktopApi = defineApi({
  id: 'chat-image-desktop',
  owner: '@dshfiles/chat',
  version: 1,
  methods: {
    previewCurrent: method({
      input: Schema.Struct({ sessionId, source }),
      output: preview,
      description:
        'Prepare a bounded preview of the current local workspace image (not its historical attachment). The owning browser receives image bytes; the same-Session agent receives only the receipt. Do not assume this is the image from a past read_image.',
      tool: { name: 'chat_image_desktop_preview_current', readOnly: true },
    }),
    inspect: method({
      input: target,
      output: availability,
      description:
        'Check desktop actions for a current-file receipt from chat_image_desktop_preview_current. Returns the OS default image app and stamp when the previewed file is unchanged.',
      tool: { name: 'chat_image_desktop_inspect', readOnly: true },
    }),
    act: method({
      input: Schema.Struct({ ...target.fields, action, stamp: Schema.String.check(Schema.isMaxLength(64)) }),
      output: Schema.Struct({ action }),
      description:
        'Open the original gallery image in its default desktop app, or reveal it in the containing folder, on the owning Host desktop. Requires a fresh stamp from chat_image_desktop_inspect. Run only when the user explicitly asked to open or reveal the image; native one-time approval is required.',
      tool: {
        name: IMAGE_DESKTOP_TOOL,
        render: result => (result.action === 'open' ? 'Image handed off to the default app.' : 'Image handed off to the file manager.'),
      },
    }),
  },
})
