import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { HostsHeader } from './hosts-header.js'

const source = (file: string): string => readFileSync(new URL(file, import.meta.url), 'utf8')

describe('Hosts page header', () => {
  it('says how linking stands in plain words, and nothing while it is unknown or off (the default)', () => {
    expect(HostsHeader.linkChip(undefined)).toBeNull()
    expect(HostsHeader.linkChip({ enabled: false, listening: false })).toBeNull()
    expect(HostsHeader.linkChip({ enabled: true, listening: true })).toBe('Open to linking')
    expect(HostsHeader.linkChip({ enabled: true, listening: false })).toBe('Linking on, not reachable')
  })
  it('names where Auto sends a thread, and nothing on an empty page', () => {
    expect(HostsHeader.autoChip(undefined, 2)).toBeNull()
    expect(HostsHeader.autoChip(null, 0)).toBeNull()
    expect(HostsHeader.autoChip(null, 2)).toBe('Auto has no free host')
    expect(HostsHeader.autoChip({ hostName: 'Build box' }, 2)).toBe('Auto sends threads to Build box')
  })
  it('counts hosts in words and draws no "none" chip', () => {
    expect(HostsHeader.countChip({ total: 0, hidden: 0 })).toBeNull()
    expect(HostsHeader.countChip({ total: 1, hidden: 0 })).toBe('1 host')
    expect(HostsHeader.countChip({ total: 3, hidden: 1 })).toBe('3 hosts · 1 hidden')
    expect(source('hosts-page.tsx')).not.toContain("'none'")
  })
  it('offers Update hosts only when there is a host to update, never disabled with no reason', () => {
    expect(HostsHeader.offersUpdate(0)).toBe(false)
    expect(HostsHeader.offersUpdate(1)).toBe(true)
    expect(source('hosts-page.tsx')).not.toContain('disabled: hosts.length === 0')
  })
  it('opens linking from a header action instead of a form above the list', () => {
    const page = source('hosts-page.tsx')
    expect(page).toContain("id: 'link-this-machine'")
    expect(page).toContain('<LinkThisMachineDialog')
    expect(page).not.toMatch(/<LinkThisMachine\s/u)
    expect(page).not.toContain('<span className="dshx:font-medium">Auto destination</span>')
  })
  it('shows linking as a dialog with one switch for its state, not a badge and a switch', () => {
    const link = source('link-machines.tsx')
    expect(link).toContain('<DialogTitle>Link this machine</DialogTitle>')
    expect(link).not.toContain("{enabled ? 'Not listening' : 'Off'}")
  })
})
