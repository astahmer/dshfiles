import { SettingsDefinitionModel } from './define.js'

export const defineSettings = SettingsDefinitionModel.define
export type { SettingsDefinition } from './define.js'
// Also brings in the `Schemastery.Meta['title']` augmentation: `.extra('title', 'What’s new')` names a field.
export type { SettingFieldTitle } from './field-title.js'
export type {
  SettingsClientOptions,
  SettingsContract,
  SettingsContribution,
  SettingsHostContribution,
  SettingsHostOptions,
  SettingsMutationState,
  SettingsReadError,
  SettingsReadErrorKind,
  SettingsSecretState,
  SettingsState,
  SettingsValue,
} from './types.js'
export type { SettingsScope } from './protocol-2.js'
export { settingsSearchEntriesSchema, settingsSearchEntryFields, settingsSearchEntrySchema, settingsSectionMetadataSchema } from './section-entries-schema.js'
export type { SettingsSearchEntry, SettingsSectionMetadata, SettingsSectionSearchProps } from './section-entries.js'
