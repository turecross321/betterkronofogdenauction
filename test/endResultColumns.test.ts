import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { parseEndResultPdf } from '../scripts/endResult'

// Column widths follow the content: here the title column starts left of where it does in end-result.pdf.
it('reads prices when the PDF columns are narrow, skipping unsold lots', async () => {
  const prices = await parseEndResultPdf(readFileSync(new URL('./fixtures/end-result-narrow-columns.pdf', import.meta.url)))
  expect(prices.size).toBe(27)
  expect(prices.get(1)).toEqual({ price: 1000, title: 'Kompressor Attack 241' })
  expect(prices.get(6)?.price).toBe(105000)
  expect(prices.has(14)).toBe(false)
})
