import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { TooltipProvider } from '@dshfiles/plugin-ui/components/ui/tooltip'
import { EffortControl } from '../src/effort-control.js'

describe('the touch effort sentence fits one line (council picker round 8, X2)', () => {
  it('says it in six words', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <EffortControl efforts={[{ id: 'low', name: 'Low' }]} onChange={() => undefined} selected={undefined} />
      </TooltipProvider>,
    )
    expect(/<p[^>]*data-model-effort-help[^>]*>([^<]*)</u.exec(html)?.[1]?.trim()).toBe('Higher effort thinks longer before answering.')
    // Tucked under its heading as a subtitle, and never wrapping.
    expect(/<p[^>]*data-model-effort-help[^>]*>/u.exec(html)?.[0]).toContain('dshx:-mt-1 dshx:shrink-0 dshx:truncate')
  })

  it('puts the phone header status on the account line', () => {
    const details = readFileSync(new URL('../src/model-details.tsx', import.meta.url), 'utf8')
    expect(details).toContain('dshx:@max-pane-compact:flex-row dshx:@max-pane-compact:items-baseline dshx:@max-pane-compact:gap-2"')
  })
})
