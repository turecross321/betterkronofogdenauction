import { AUCTION_ORIGIN as ORIGIN, IMAGE_ORIGIN } from '../../shared/links.ts'

export { ORIGIN, IMAGE_ORIGIN }

export interface ScrapedResponse {
  text: string
  receivedAt: number
}

export type Scrape = (path: string) => Promise<ScrapedResponse>

export function scrapeUrl(path: string, origin = ORIGIN): URL {
  const url = new URL(path, origin)
  if ((origin !== ORIGIN && origin !== IMAGE_ORIGIN) || url.origin !== origin || url.username || url.password) {
    throw new Error('Unexpected scrape URL')
  }
  return url
}

export async function fetchSource(path: string, origin = ORIGIN, signal = AbortSignal.timeout(8_000)): Promise<Response> {
  const url = scrapeUrl(path, origin)
  const response = await fetch(url, {
    headers: { 'User-Agent': 'auction-browser', 'Cache-Control': 'no-cache' },
    redirect: 'manual', // Workers reject 'error'; a 3xx fails the ok check below.
    signal,
  })
  if (!response.ok) throw new Error(`Upstream HTTP ${response.status}`)
  return response
}

export const scrape: Scrape = async path => {
  const response = await fetchSource(path)
  const receivedAt = Date.now()
  return { text: await response.text(), receivedAt }
}

export function auctionPath(endpoint: string, params: Record<string, string | number>): string {
  return `/auk/${endpoint}?${new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)]))}`
}

export const objectPath = (auctionId: string, lotNumber: number) => auctionPath('w.object', { inC: 'KFM', inA: auctionId, inO: lotNumber })
