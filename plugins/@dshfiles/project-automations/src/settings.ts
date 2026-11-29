import Schema from '@deepseek-ai/schemastery'
import { defineSettings, type SettingsValue } from '@dshfiles/dshx/settings'

export const projectAutomationsSettings = defineSettings({
  namespace: 'dshfiles-project-automations',
  schema: Schema.object({
    publishThroughPublicAccess: Schema.boolean()
      .default(true)
      .description(
        'Publish /automations/webhook through Settings › Public access (when a provider is on), so senders outside this machine can reach signed webhooks and the copied URL is the public one. Only that path is published, never the DSH UI.',
      ),
    githubDeliveryWindowHours: Schema.natural()
      .min(1)
      .max(168)
      .default(24)
      .description('How long a GitHub delivery id is remembered, so a redelivery cannot start another thread.'),
  }),
  applies: 'live',
})

export type ProjectAutomationsSettings = SettingsValue<typeof projectAutomationsSettings.schema>
