import type { OpenTarget } from './api.js'

/** `Rider` or `/Applications/Rider.app` both read as Rider. */
const applicationName = (application: string): string => {
  const base =
    application
      .trim()
      .split('/')
      .filter(part => part.length > 0)
      .at(-1) ?? application
  return base.replace(/\.app$/u, '') || 'IDE'
}

const folderName = (path: string): string =>
  path
    .split('/')
    .filter(part => part.length > 0)
    .at(-1) ?? path

const GATEWAY_SCHEME = 'jetbrains-gateway://'

/** The SSH target a Gateway link names, as `user@host:port`; null when the fragment lacks one of them. */
const sshTarget = (link: string): string | null => {
  const hash = link.indexOf('#')
  if (hash < 0) return null
  const fields = new URLSearchParams(link.slice(hash + 1))
  const user = fields.get('user')
  const host = fields.get('host')
  const port = fields.get('port')
  return user && host && port ? `${user}@${host}:${port}` : null
}

export type GatewayToast =
  | { readonly ok: true; readonly link: string; readonly title: string; readonly description: string }
  | { readonly ok: false; readonly title: string; readonly description: string }

export class OpenInIdeUi {
  static readonly applicationName = applicationName
  static readonly label = (application: string): string => `Open in ${applicationName(application)}`
  static readonly paletteLabel = 'Open thread in IDE'
  static readonly opened = (target: OpenTarget): string =>
    `Opened ${folderName(target.path)}${target.source === 'thread-workspace' ? ' (thread workspace)' : ''} in ${applicationName(target.application)}`
  /** What the browser does with a Gateway link: only a `jetbrains-gateway://` link is opened, and the toast names its SSH target. */
  static readonly gatewayToast = (target: OpenTarget & { readonly link: string }): GatewayToast => {
    if (!target.link.startsWith(GATEWAY_SCHEME))
      return {
        ok: false,
        title: 'The folder did not open',
        description: `DSH answered with a link that is not a JetBrains Gateway link, so it was not opened. Check the launch setting in Settings › dshfiles-open-in-ide, or open ${target.path} in your IDE yourself.`,
      }
    const ssh = sshTarget(target.link) ?? 'the configured SSH target'
    return {
      ok: true,
      link: target.link,
      title: `Opening ${folderName(target.path)} in ${applicationName(target.application)} through JetBrains Gateway`,
      description: `Gateway connects to ${ssh}. If that is wrong, set sshHost or sshUser in Settings › dshfiles-open-in-ide. Nothing happened? Install JetBrains Gateway, or open the link again.`,
    }
  }
}
