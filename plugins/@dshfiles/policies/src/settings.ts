import Schema from '@deepseek-ai/schemastery'
import { defineSettings } from '@dshfiles/dshx/settings'

export const policiesSettings = defineSettings({
  namespace: 'dshfiles-policies',
  schema: Schema.object({
    rules: Schema.array(
      Schema.object({
        name: Schema.string().default('').description('Short name shown in the refusal, such as “no force push”.'),
        tool: Schema.string()
          .default('*')
          .description('Tool name the rule covers; `*` matches any run of characters, so `mcp__*` covers every MCP tool and `*` every tool.'),
        match: Schema.string()
          .extra('title', 'Arguments match')
          .default('')
          .description('Regular expression tested against the call’s arguments as JSON, such as `git push.*--force`. Empty denies every call of the tool.'),
        reason: Schema.string().default('').description('Why it is denied; the agent reads it in the refusal.'),
        enabled: Schema.boolean().extra('title', 'On').default(true),
      }),
    )
      .default([])
      .description(
        [
          'When: an enabled rule matches both the tool name and its arguments. The tool pattern checks the whole name (* is a wildcard). The match pattern checks JSON arguments as a case-sensitive regular expression.',
          'Then: deny the call. Approval cannot override a denial. An empty or invalid match pattern denies every call whose tool matches.',
          'A new rule is on, matches every tool and has an empty match. Turn a rule off to keep it without applying it. Its name and reason appear in the refusal. Advanced shows the same rules as JSON.',
          'Past impact: unknown. This editor does not check past calls; unknown is not zero matches.',
        ].join('\n'),
      ),
  }),
})
