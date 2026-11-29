import { describe, expect, it } from 'vitest'
import { PanelTitlesModel } from './panel-titles.js'

describe('main tab titles', () => {
  const titles = PanelTitlesModel.destinationTitles([{ panelId: 'my-page', destination: 'observe', label: 'My page' }])

  it('qualifies a page by its destination unless they share one name (no "Inbox › Inbox", round ten)', () => {
    const named = PanelTitlesModel.destinationTitles([
      { panelId: 'same-name', destination: 'inbox', label: 'Inbox' },
      { panelId: 'other-name', destination: 'inbox', label: 'Waiting threads' },
    ])
    expect(named.find(title => title.panelId === 'same-name')?.discoveryTitle).toBe('Inbox')
    expect(named.find(title => title.panelId === 'other-name')?.discoveryTitle).toBe('Inbox › Waiting threads')
  })

  it('names a destination section by its section label, never by its plugin', () => {
    expect(PanelTitlesModel.titleOf('dshfiles-usage', 'Usage: Analytics', titles)).toBe('Usage')
    expect(PanelTitlesModel.titleOf('dshfiles-jujutsu', 'Jujutsu: Revision graph', titles)).toBe('History')
    expect(PanelTitlesModel.titleOf('my-page', 'Mine: Page', titles)).toBe('My page')
  })

  it('qualifies discovery labels for built-in and contributed sections', () => {
    expect(titles.find(title => title.panelId === 'dshfiles-agents')?.discoveryTitle).toBe('Agents › Directory')
    expect(titles.find(title => title.panelId === 'my-page')?.discoveryTitle).toBe('Observe › My page')
  })

  it('drops the plugin prefix of any other page and keeps a plain label', () => {
    expect(PanelTitlesModel.titleOf('unknown', 'Some Plugin: Things', titles)).toBe('Things')
    expect(PanelTitlesModel.titleOf('unknown', 'Things', titles)).toBe('Things')
    expect(PanelTitlesModel.titleOf('unknown', undefined, titles)).toBeUndefined()
  })

  it('draws a stored or requested tab title without its plugin prefix too', () => {
    expect(PanelTitlesModel.tabTitleOf('Schedule: Schedules', undefined, 'Schedules')).toBe('Schedules')
    expect(PanelTitlesModel.tabTitleOf(undefined, 'Plugins', 'Plugins')).toBe('Plugins')
    expect(PanelTitlesModel.tabTitleOf(undefined, undefined, 'Agent toolkit')).toBe('Agent toolkit')
  })
})
