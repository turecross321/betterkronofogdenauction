import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'

export function parseEndResultPath(html: string): string {
  const redirect = /^\s*<script(?:\s+type="text\/javascript")?>\s*document\.location\s*=\s*(["'])(\/auktemp\/[\w-]+\.pdf)\1\s*;?\s*<\/script>\s*$/i.exec(html)
  if (!redirect) throw new Error('Invalid end-result PDF redirect')
  return redirect[2]
}

interface PdfPrice {
  price: number
  title: string
}

export async function parseEndResultPdf(bytes: Uint8Array): Promise<Map<number, PdfPrice>> {
  const task = getDocument({ data: new Uint8Array(bytes), disableFontFace: true, useSystemFonts: false, stopAtErrors: true })
  const prices = new Map<number, PdfPrice>()
  try {
    const pdf = await task.promise
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n)
      const [left, , right] = page.view
      const { items } = await page.getTextContent()
      const text = items.flatMap(item => 'str' in item && item.str.trim() ? [item] : [])
      if (n === 1 && !text[0]?.str.startsWith('Slutprislista')) throw new Error('Missing end-result PDF heading')

      // wkhtmltopdf sizes the lot, price and title columns to their content, so x positions vary
      // between rounds. Read cells in order; the price is always the cell after the lot number.
      const rows = new Map<number, typeof text>()
      for (const item of text) {
        const baseline = Math.round(item.transform[5])
        const row = rows.get(baseline) ?? []
        row.push(item)
        rows.set(baseline, row)
      }
      for (const row of rows.values()) {
        row.sort((a, b) => a.transform[4] - b.transform[4])
        const [lot, amount = '', ...rest] = row.map(item => item.str.trim())
        if (!/^\d+$/.test(lot) || (row[0].transform[4] - left) / (right - left) >= 0.12) continue
        if (amount === '-') continue // listed without a hammer price
        const title = rest.join(' ')
        const money = /^(\d+|\d{1,3}(?:\s+\d{3})+)\s*SEK$/i.exec(amount)
        if (!money) throw new Error(`Unreadable price for lot ${lot}: ${amount}`)
        const lotNumber = Number(lot)
        const price = Number(money[1].replace(/\s/g, ''))
        if (!Number.isSafeInteger(lotNumber) || lotNumber < 1 || !Number.isSafeInteger(price) || prices.has(lotNumber)) {
          throw new Error(`Invalid or duplicate priced lot ${lot}`)
        }
        prices.set(lotNumber, { price, title })
      }
    }
    return prices
  } finally {
    await task.destroy()
  }
}
