import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const source = (file: string): string => readFileSync(new URL(file, import.meta.url), 'utf8')
const english = (): string => {
  const locales = source('locales.ts')
  return locales.slice(locales.indexOf('const en = {'), locales.indexOf('const zh'))
}

describe('MCP servers page', () => {
  it('has one name, the one the navigation uses', () => {
    expect(english()).not.toContain('Global MCP servers')
    expect(source('manager-view.tsx')).toContain("heading={t('title')}")
  })
  it('describes what the page is for in at most 72 characters', () => {
    expect(english()).toContain("subtitle: 'Tool servers your agents can call.'")
  })
  it('opens the add form from the header primary action, in a dialog', () => {
    const view = source('manager-view.tsx')
    expect(view).toMatch(/primaryAction=\{\{\s*id: 'add-server'/u)
    expect(view).not.toMatch(/<ServerEditor\s/u)
  })
  it('saves preferences as they change, with fields as wide as what they hold (round ten)', () => {
    const form = source('preferences-form.tsx')
    expect(form).not.toMatch(/type="submit"|savePreferences/u)
    expect(english()).not.toContain('savePreferences')
    expect(form).toContain('onCheckedChange={connectOnStartup => write({ connectOnStartup })}')
    expect(form).toMatch(/<InputGroup className="dshx:w-28 dshx:shrink-0">/u)
    expect(form).toContain('dshx:w-64 dshx:max-w-full')
  })
  it('reads a typed timeout and client name before saving them', async () => {
    const { PreferencesFormModel } = await import('./preferences-form.js')
    expect(PreferencesFormModel.timeoutSeconds(' 30 ')).toBe(30)
    expect(PreferencesFormModel.timeoutSeconds('4')).toBeUndefined()
    expect(PreferencesFormModel.timeoutSeconds('601')).toBeUndefined()
    expect(PreferencesFormModel.timeoutSeconds('3.5')).toBeUndefined()
    expect(PreferencesFormModel.clientName('  DSH  ')).toBe('DSH')
    expect(PreferencesFormModel.clientName('   ')).toBeUndefined()
  })
  it('carries the rail glyph before its title, as every destination page does (round ten 10b)', () => {
    expect(source('manager-view.tsx')).toMatch(/mark=\{mcpServersGlyph\(\)\}\s+markTone="settings"/u)
    expect(source('client.tsx')).toContain("import { mcpServersGlyph as icon } from './servers-glyph.js'")
  })
  it('offers Add server from the empty list instead of a dead end (round ten)', () => {
    expect(source('manager-view.tsx')).toMatch(/<EmptyState\s+action=\{\{ label: t\('addServer'\)/u)
  })
  it('uses the kit inputs as they are and a plain OAuth label', () => {
    expect(source('server-editor.tsx')).not.toMatch(/bg-muted|filledControls/u)
    expect(english()).toContain("useOAuth: 'Sign in with OAuth',")
  })
})
