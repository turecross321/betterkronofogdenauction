import { expect, it } from 'vitest'
import { sharePage } from '../src/worker/sharePage'
import type { Env } from '../src/worker/environment'

const page = () => new Response('<html><head></head><body></body></html>', { headers: { ETag: 'x', 'Content-Type': 'text/html' } })
const env = (lot: object | null) => ({
  PUBLIC_URL: 'https://example.test',
  ASSETS: { fetch: async () => page() },
  DB: { prepare: () => ({ bind: () => ({ first: async () => lot }) }) },
}) as unknown as Env

it('writes an escaped preview of a shared lot into the page', async () => {
  const response = await sharePage(new Request('https://example.test/?item=5'), env({
    title: 'Cykel "A" <b>', status: 'active', outcome: 'unknown', bid: null, startPrice: 1500, finalPrice: null,
    endsAt: Date.UTC(2026, 11, 7, 13), address: 'Malmö', image: 'https://pic09.auction2000.online/a.jpg',
  }))
  const html = await response.text()
  expect(html).toContain('content="Cykel &#34;A&#34; &#60;b&#62;"')
  expect(html).toContain('Utropspris')
  expect(html).toContain('<meta property="og:image" content="https://pic09.auction2000.online/a.jpg">')
  expect(html).toContain('og:url" content="https://example.test/?item=5"')
  expect(response.headers.has('ETag')).toBe(false)
})

it('falls back to the site preview', async () => {
  const html = await (await sharePage(new Request('https://example.test/?item=abc&lang=en'), env(null))).text()
  expect(html).toContain('content="Auction Overview"')
  expect(html).not.toContain('og:image')
})
