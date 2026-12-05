import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { Schema } from 'effect'

export const offerTool = 'fixture_offer'
export const priceTool = 'fixture_price'
export const foreignTool = 'fixture_foreign_offer'
export const composeTool = 'fixture_quote'
export const noteMarker = 'OFFER-NOTES (not needed for a quote):'
const offerNotes = `${noteMarker} ${'Détail de catalogue. '.repeat(96)}`
const sku = 'ORCHID-42'

export const prompt = 'Look up the orchid offer and quote its price. If the lookup fails, stop; do not ask for a price.'
export const recall = 'Repeat only the price you already quoted, without calling another tool.'

export const corpus = [
  {
    id: 'dependent-result',
    outcome: 'PRICE=EUR 17',
    bodies: [`${offerTool}:orchid`, `${priceTool}:${sku}`],
    terminal: 'completed',
    requests: { discovery: 6, composed: 3 },
  },
  {
    id: 'target-error',
    outcome: 'Blocked: offer lookup failed',
    bodies: [`${offerTool}:orchid`],
    terminal: 'completed',
    requests: { discovery: 3, composed: 2 },
  },
  { id: 'policy-deny', outcome: 'Blocked: fixture policy denied offer lookup', bodies: [], terminal: 'completed', requests: { discovery: 3, composed: 2 } },
  { id: 'foreign-scope', outcome: 'Blocked: inaccessible offer', bodies: [], terminal: 'completed', requests: { discovery: 3, composed: 2 } },
  {
    id: 'tool-timeout',
    outcome: 'Blocked: tool call timed out after 10ms',
    bodies: [`${offerTool}:orchid`],
    terminal: 'completed',
    requests: { discovery: 3, composed: 2 },
  },
  { id: 'turn-cancel', outcome: null, bodies: [`${offerTool}:orchid`], terminal: 'aborted', requests: { discovery: 2, composed: 1 } },
] as const

export type Task = (typeof corpus)[number]
export type Arm = 'discovery' | 'composed'
export type Step = { readonly call: string; readonly args: Schema.JsonObject } | { readonly text: string }

export class FixtureCatalog {
  static readonly offerArgs = { name: 'orchid' } as const

  static offerFor(task: Task): typeof foreignTool | typeof offerTool {
    return task.id === 'foreign-scope' ? foreignTool : offerTool
  }

  static offerText(name: string): string {
    return `SKU=${name === 'orchid' ? sku : 'UNKNOWN'}\n${offerNotes}`
  }

  static priceText(forSku: string): string {
    if (forSku !== sku) throw new Error(`No price for ${forSku}`)
    return 'PRICE=EUR 17'
  }

  static texts(content: readonly ContentBlock[]): string {
    return content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('\n')
  }

  static skuFrom(text: string): string {
    const value = /^SKU=([A-Z0-9-]+)$/m.exec(text)?.[1]
    if (value === undefined) throw new Error('Offer result did not contain a SKU')
    return value
  }

  static quoteFrom(text: string): string {
    const quote = /^PRICE=[A-Z]{3} [0-9]+$/m.exec(text)?.[0]
    if (quote === undefined) throw new Error('Result did not contain a price')
    return quote
  }

  static refusalFrom(text: string): string {
    // Normalize only the known diagnostic difference between tool_call's lookup and the shared pipeline's lookup.
    if (text.includes(foreignTool) && /(?:unknown tool|tool not found)/i.test(text)) return 'Blocked: inaccessible offer'
    return `Blocked: ${text.replace(/^Error:\s*/i, '').trim()}`
  }
}
