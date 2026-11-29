import { describe, expect, it } from 'vitest'
import { ThreadLinks } from './thread-links.js'
import { REQUESTS_VIEW_ID, traceViewDetails } from './view-details.js'

describe('traceViewDetails', () => {
  it('describes the Traces and Requests thread views, each with its own glyph (R5 chooser)', () => {
    const details = traceViewDetails(key => `${key}.`)
    expect(details.map(detail => detail.viewId)).toEqual([ThreadLinks.viewId, REQUESTS_VIEW_ID])
    expect(details.map(detail => detail.description())).toEqual(['viewTracesDescription.', 'viewRequestsDescription.'])
    expect(new Set(details.map(detail => detail.icon)).size).toBe(2)
  })
})
