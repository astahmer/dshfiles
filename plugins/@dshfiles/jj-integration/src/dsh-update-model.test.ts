import { describe, expect, it } from 'vitest'
import { DshUpdateModel, type UpdateCheckView } from './dsh-update-model.js'

const NOW = Date.UTC(2026, 10, 29, 12)

const check = (patch: Partial<UpdateCheckView> = {}): UpdateCheckView => ({
  checkout: { path: '/Users/someone/dev/dshfiles', workspace: 'default', bookmark: 'main', remote: 'origin' },
  unavailable: null,
  fetch: null,
  origin: 'same',
  target: null,
  incoming: [],
  incomingCount: 0,
  localOnly: 0,
  plan: null,
  planError: null,
  canApply: false,
  blocked: null,
  commands: [],
  job: null,
  ...patch,
})

describe('Update DSH wording', () => {
  it('never says up to date while main and origin have diverged, and names the next step', () => {
    const diverged = check({ origin: 'diverged', localOnly: 1, fetch: { status: 'fetched', message: null, at: NOW } })
    const line = DshUpdateModel.headline(diverged)
    expect(line).not.toContain('up to date')
    expect(line).toBe('Cannot update: main has diverged from origin. Rebase or push your local work, then check again')
  })

  it('says up to date only after a fetch found nothing, and asks for a fetch before one', () => {
    expect(DshUpdateModel.headline(check({ fetch: { status: 'fetched', message: null, at: NOW } }))).toBe('DSH is up to date')
    expect(DshUpdateModel.headline(check())).toBe('Up to date with the last fetch of origin: check for updates to fetch now')
    expect(DshUpdateModel.headline(check({ fetch: { status: 'failed', message: 'offline', at: NOW } }))).toContain('Could not fetch origin')
    expect(DshUpdateModel.headline(check({ origin: 'no-remote' }))).toBe('Nothing to update from: origin has no main')
    expect(DshUpdateModel.headline(check({ incomingCount: 3, origin: 'origin-ahead' }))).toBe('3 new revisions for DSH: review them, then Update')
  })

  it('lists status facts as separate items with the home folder as ~', () => {
    const facts = DshUpdateModel.statusFacts(check({ localOnly: 1 }), NOW)
    expect(facts).toEqual(['default workspace', '~/dev/dshfiles', 'origin not fetched since DSH started', '1 local revision not on origin'])
    expect(DshUpdateModel.statusFacts(check({ fetch: { status: 'fetched', message: null, at: NOW - 5 * 60_000 } }), NOW)[2]).toBe('origin fetched 5 min ago')
    expect(facts.join(' ')).not.toContain('/Users/')
  })

  it('keeps the account name out of the blocked text and the commands', () => {
    const blocked = DshUpdateModel.blocked({
      origin: 'diverged',
      incomingCount: 0,
      localOnly: 1,
      bookmark: 'main',
      remote: 'origin',
      path: '/home/someone/dev/dsh files',
      running: false,
    })
    expect(blocked).toContain('In ~/dev/dsh files, rebase')
    const commands = DshUpdateModel.commands({
      path: '/Users/someone/dev/dshfiles',
      workspace: 'default',
      bookmark: 'main',
      remote: 'origin',
      origin: 'origin-ahead',
      dshxBin: '/Users/someone/dev/dshfiles/tooling/dshx/packages/dshx/dist/cli/bin.js',
    })
    expect(commands[0]).toBe('cd ~/dev/dshfiles')
    expect(commands.join('\n')).not.toContain('/Users/')
    expect(DshUpdateModel.commands({ path: '/home/a/my repo', workspace: 'w', bookmark: 'main', remote: 'origin', origin: 'same', dshxBin: 'dshx' })[0]).toBe(
      "cd ~/'my repo'",
    )
    expect(DshUpdateModel.displayPath('C:\\Users\\someone\\dev')).toBe('~\\dev')
    expect(DshUpdateModel.displayPath('/opt/dsh')).toBe('/opt/dsh')
  })

  it('splits backtick-quoted commands into code runs', () => {
    expect(DshUpdateModel.codeSegments('rebase (`jj rebase -b main`) or push')).toEqual([
      { text: 'rebase (', code: false },
      { text: 'jj rebase -b main', code: true },
      { text: ') or push', code: false },
    ])
    expect(DshUpdateModel.codeSegments('no code here')).toEqual([{ text: 'no code here', code: false }])
    expect(DshUpdateModel.codeSegments('`a` and a stray ` tick')).toEqual([
      { text: 'a', code: true },
      { text: ' and a stray ` tick', code: false },
    ])
  })
})
