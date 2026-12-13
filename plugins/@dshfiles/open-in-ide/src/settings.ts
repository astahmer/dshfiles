import Schema from '@deepseek-ai/schemastery'
import { Settings } from '@dshfiles/dshx/effect/settings'
import { defineSettings, type SettingsValue } from '@dshfiles/dshx/settings'

export const openInIdeSettings = defineSettings({
  namespace: 'dshfiles-open-in-ide',
  schema: Schema.object({
    application: Schema.string()
      .default('Rider')
      .description(
        'macOS application that opens the thread’s folder, by name or path, as `open -a` takes it: Rider, Visual Studio Code, Cursor, Finder… An IDE that already has the folder open brings that window to the front.',
      ),
    headerButton: Schema.boolean().default(true).description('Show the Open in button in each thread’s header. The command palette action stays.'),
    launch: Schema.union([
      Schema.const('auto').description('Auto: `open -a` when DSH runs on a Mac, a JetBrains Gateway link on any other machine'),
      Schema.const('open').description('Open: `/usr/bin/open -a` on the machine running DSH (macOS only)'),
      Schema.const('gateway').description('Gateway: a `jetbrains-gateway://` SSH link your browser opens on your computer'),
    ])
      .default('auto')
      .description(
        'How the folder opens. Gateway suits DSH on a remote machine (a Linux VPS): nothing starts there; your browser opens a link and JetBrains Gateway connects back over SSH.',
      ),
    sshHost: Schema.string()
      .default('')
      .collapse()
      .description(
        'Gateway: the host name your computer reaches the DSH machine by over SSH (a Tailscale name, for example). Empty uses that machine’s own host name.',
      ),
    sshUser: Schema.string().default('').collapse().description('Gateway: the SSH user. Empty uses the user that runs DSH.'),
    sshPort: Schema.natural().min(1).max(65_535).default(22).collapse().description('Gateway: the SSH port.'),
    idePath: Schema.string()
      .default('')
      .collapse()
      .description(
        'Gateway: the IDE backend folder on the DSH machine. Empty picks the newest folder under ~/.cache/JetBrains/RemoteDev/dist whose name contains the application (Rider). An absolute path, or one starting with ~/.',
      ),
  }),
  applies: 'live',
})

export type OpenInIdeSettingsValue = SettingsValue<typeof openInIdeSettings.schema>

export const OpenInIdeSettings = Settings.Tag<OpenInIdeSettingsValue>(openInIdeSettings.namespace)
