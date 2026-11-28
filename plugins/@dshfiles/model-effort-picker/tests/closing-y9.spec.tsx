import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ListEmptyState } from '../src/empty-state.js'

describe('the desktop no-match message sits under the field (picker closing, Y9)', () => {
  it('starts 24 px below the search with a mouse, keeping the phone centred', () => {
    const html = renderToStaticMarkup(<ListEmptyState kind="no-match" onClearSearch={() => undefined} query="zz" />)
    expect(html).toContain('dshx:pointer-fine:justify-start dshx:pointer-fine:pt-4.25')
  })
})
