import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const source = (file: string): string => readFileSync(new URL(file, import.meta.url), 'utf8')

describe('ai-accounts on the kit as it is (round ten kit follow-ups)', () => {
  it('names the account switch, not only its wrapping label', () => {
    expect(source('account-detail.tsx')).toMatch(/<Switch\s+aria-label=/u)
  })

  it('draws account and provider sections with the kit line tabs, unrestyled', () => {
    for (const file of ['account-detail.tsx', 'native-provider-detail.tsx']) {
      const text = source(file)
      expect(text).toMatch(/<TabsList variant="line" aria-label="[^"]+">/u)
      expect(text).not.toMatch(/<TabsTrigger\s+className=/u)
    }
  })

  it('picks the sign-in method with the kit ToggleGroup, not pressed buttons', () => {
    const text = source('account-connection-options.tsx')
    expect(text).toContain('<ToggleGroup')
    expect(text).not.toContain('aria-pressed={method === props.method}')
  })

  it('sizes the quota data pages with the kit wide frame, not private caps', () => {
    for (const file of ['quota-forecast-panel.tsx', 'usage-history-panel.tsx', 'quota-continuations.tsx'])
      expect(source(file)).not.toMatch(/max-w-\[1[56]00px\]/u)
    expect(source('quota-forecast-panel.tsx')).toContain('width="wide"')
    expect(source('usage-history-panel.tsx')).toContain('width="wide"')
  })
})
