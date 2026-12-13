import * as Schema from 'effect/Schema'
import { AiAccountsSchema } from './effect-schema.js'

export type ContinuationMessage = {
  readonly content: readonly { readonly type: string; readonly text?: string }[]
  readonly source: { readonly kind: string; readonly rpcId?: unknown }
}

export type UserActivityIdentity = {
  readonly continuationId: string | null
  readonly queueSource: 'manual' | 'schedule' | null
}

const CONTINUATION_MARKER = 'ai-accounts-quota-continuation'
const SCHEDULE_REMINDER_HEADER = '[SCHEDULE REMINDER]\n'
// DSH's Schedule service tells each live Session a task involves about every create, edit or delete with this framing.
// It says itself that it is "not a delivery of the task and needs no action": it is never newer user work.
const SCHEDULE_CHANGE_HEADER = '[SCHEDULE CHANGE]\n'
// The Schedule service delivers a one-shot reminder as framing whose last line carries the stored prompt as JSON.
const SCHEDULE_REMINDER_PROMPT_LINE = /\nreminder_prompt_json: (".*")$/

export class QuotaContinuationMessage {
  static markerFor = (continuationId: string): string => `<!-- ${CONTINUATION_MARKER}:${continuationId} -->`

  static promptFor = (continuationId: string): string =>
    `${QuotaContinuationMessage.markerFor(continuationId)}\nA provider quota interrupted the previous turn. Review the latest user request, the recorded tool outcomes, and the current state. Continue only when earlier actions have known outcomes; ask before repeating anything that may already have taken effect.`

  private static textOf = (message: ContinuationMessage): string | null => {
    if (message.content.length !== 1 || message.content[0]?.type !== 'text') return null
    return message.content[0].text ?? null
  }

  private static scheduledPromptOf = (text: string): string | null => {
    if (!text.startsWith(SCHEDULE_REMINDER_HEADER)) return text
    const encoded = SCHEDULE_REMINDER_PROMPT_LINE.exec(text)?.[1]
    if (encoded === undefined) return null
    try {
      const prompt = AiAccountsSchema.decodeResult(Schema.String, JSON.parse(encoded))
      return prompt._tag === 'Success' ? prompt.success : null
    } catch {
      return null
    }
  }

  static continuationIdOf = (message: ContinuationMessage): string | null => {
    const text = QuotaContinuationMessage.textOf(message)
    if (text === null) return null
    const prompt = message.source.kind === 'schedule' ? QuotaContinuationMessage.scheduledPromptOf(text) : text
    const continuationId = prompt?.match(/^<!-- ai-accounts-quota-continuation:([0-9a-f-]{36}) -->\n/i)?.[1]
    if (continuationId === undefined || prompt !== QuotaContinuationMessage.promptFor(continuationId)) return null
    if (message.source.kind === 'schedule') return continuationId
    if (message.source.kind === 'user' && message.source.rpcId === continuationId) return continuationId
    return null
  }

  /** A Schedule service change notice: informational, so it neither runs nor overtakes a recovery. */
  static isScheduleChangeNotice = (message: ContinuationMessage): boolean =>
    message.source.kind === 'schedule' && (QuotaContinuationMessage.textOf(message)?.startsWith(SCHEDULE_CHANGE_HEADER) ?? false)

  /** Work that overtakes a recovery: anything but the recovery's own prompt or a schedule change notice. */
  static isNewerWork = (message: ContinuationMessage): boolean =>
    QuotaContinuationMessage.continuationIdOf(message) === null && !QuotaContinuationMessage.isScheduleChangeNotice(message)

  /** The activity a recorded user message stands for, or `undefined` for a schedule change notice. */
  static activityForMessage = (message: ContinuationMessage): UserActivityIdentity | undefined =>
    QuotaContinuationMessage.isScheduleChangeNotice(message) ? undefined : QuotaContinuationMessage.userActivityForMessage(message)

  static userActivityForMessage = (message: ContinuationMessage): UserActivityIdentity => {
    const continuationId = QuotaContinuationMessage.continuationIdOf(message)
    return {
      continuationId,
      queueSource: continuationId === null ? null : message.source.kind === 'schedule' ? 'schedule' : 'manual',
    }
  }
}
