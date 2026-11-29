/**
 * A settings field's own label. Settings forms otherwise name a field after its key (`maxTabs` → "Max tabs"), which
 * reads badly for keys such as `whatsNew` ("Whats new") or `redactGenAiContent` ("Redact gen ai content"). Set one on
 * the field with Schemastery's `extra`, a plain string or one per language:
 *
 * ```ts
 * whatsNew: Schema.boolean().default(true).extra('title', 'What’s new').description('…')
 * ```
 *
 * It travels in the serialized schema's `meta.title`, which the Settings form reads before it falls back to the key.
 */
export type SettingFieldTitle = string | { readonly [language: string]: string }

declare global {
  namespace Schemastery {
    interface Meta<T = any> {
      /** The field's label in Settings, when its key does not read as one. See `SettingFieldTitle`. */
      title?: SettingFieldTitle
    }
  }
}
