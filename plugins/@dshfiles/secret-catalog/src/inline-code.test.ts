import { describe, expect, it } from 'vitest'
import { inlineCodeParts } from './inline-code.js'

describe('inlineCodeParts', () => {
  it('turns backticked commands into code parts and keeps no backtick', () => {
    const parts = inlineCodeParts('If the vault is locked, run `secret unlock --store`. Then Retry.')
    expect(parts).toEqual([
      { code: false, text: 'If the vault is locked, run ' },
      { code: true, text: 'secret unlock --store' },
      { code: false, text: '. Then Retry.' },
    ])
    expect(parts.map(part => part.text).join('')).not.toContain('`')
  })
})
