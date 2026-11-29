import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { TooltipProvider } from '@dshfiles/plugin-ui/components/ui/tooltip'
import { EffortControl } from '../src/effort-control.js'

describe('eight levels and no route fit a 320 px phone (picker closing, Y10)', () => {
  it('hides the effort help line under 340 px (the "?" keeps it)', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <EffortControl efforts={[{ id: 'low', name: 'Low' }]} onChange={() => undefined} selected={undefined} />
      </TooltipProvider>,
    )
    expect(/<p[^>]*data-model-effort-help[^>]*>/u.exec(html)?.[0]).toContain('dshx:max-[340px]:hidden!')
  })

  it('brings the Fallbacks row closer under 340 px', () => {
    expect(readFileSync(new URL('../src/fallbacks-section.tsx', import.meta.url), 'utf8')).toContain(
      'dshx:mt-3 dshx:max-[340px]:mt-1.5 dshx:flex dshx:flex-col dshx:gap-1" data-model-fallbacks',
    )
  })
})
