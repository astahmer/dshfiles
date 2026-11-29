// @vitest-environment jsdom
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ToggleGroup, ToggleGroupItem } from '../src/components/ui/toggle-group'

describe('quiet single-choice filter (round ten)', () => {
  it('draws its chosen item pressed from data-state, since Radix gives it aria-checked, not aria-pressed', () => {
    const { getByRole } = render(
      <ToggleGroup type="single" variant="quiet" value="a" aria-label="Range">
        <ToggleGroupItem value="a">Today</ToggleGroupItem>
        <ToggleGroupItem value="b">7 d</ToggleGroupItem>
      </ToggleGroup>,
    )
    const on = getByRole('radio', { name: 'Today' })
    expect(on.getAttribute('aria-pressed')).toBeNull()
    expect(on.className).toContain('dshx:data-[state=on]:border-field-border')
    expect(on.className).toContain('dshx:data-[state=on]:bg-selected-wash')
  })
})
