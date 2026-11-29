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

export class OpenInIdeUi {
  static readonly applicationName = applicationName
  static readonly label = (application: string): string => `Open in ${applicationName(application)}`
  static readonly paletteLabel = 'Open thread in IDE'
  static readonly opened = (target: OpenTarget): string =>
    `Opened ${folderName(target.path)}${target.source === 'thread-workspace' ? ' (thread workspace)' : ''} in ${applicationName(target.application)}`
}
