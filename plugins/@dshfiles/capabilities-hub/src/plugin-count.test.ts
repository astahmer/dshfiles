import { describe, expect, it } from 'vitest'
import { pluginCountLabel } from './hub-model.js'

describe('the DSH plugins card count', () => {
  it('says plugins in Settings › Plugins words, and never calls Loader rows plugins', () => {
    expect(pluginCountLabel({ total: 105, enabled: 105, unit: 'plugins' })).toBe('105 of 105 plugins are on')
    expect(pluginCountLabel({ total: 309, enabled: 251, unit: 'parts' })).toBe('309 parts loaded, 251 on')
    expect(pluginCountLabel({ total: 309, enabled: 251, unit: 'parts' })).not.toContain('plugin')
  })
})
