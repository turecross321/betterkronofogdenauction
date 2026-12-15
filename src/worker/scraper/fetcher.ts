import { AUCTION_ORIGIN as ORIGIN, IMAGE_ORIGIN } from '../../shared/links.ts'

export { ORIGIN, IMAGE_ORIGIN }

export interface ScrapedResponse {
  text: string
  receivedAt: number
}

export type Scrape = (path: string) => Promise<ScrapedResponse>
export type FetchThumbnail = (url: string) => Promise<Uint8Array | null>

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

async function fetchJpeg(url: string, maxBytes: number, signal: AbortSignal): Promise<Uint8Array | null> {
  try {
    const response = await fetchSource(url, IMAGE_ORIGIN, signal)
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.length < 4 || bytes.length > maxBytes || bytes[0] !== 0xff || bytes[1] !== 0xd8
      || bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) {
      return null
    }
    return bytes
  } catch {
    return null
  }
}

export const fetchThumbnail = (url: string, signal = AbortSignal.timeout(8_000)): Promise<Uint8Array | null> =>
  fetchJpeg(url, 40 * 1024, signal)

export const fetchImage = (url: string, signal = AbortSignal.timeout(12_000)): Promise<Uint8Array | null> =>
  fetchJpeg(url, 10 * 1024 * 1024, signal)

export function auctionPath(endpoint: string, params: Record<string, string | number>): string {
  return `/auk/${endpoint}?${new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)]))}`
}

export const objectPath = (auctionId: string, lotNumber: number) => auctionPath('w.object', { inC: 'KFM', inA: auctionId, inO: lotNumber })
