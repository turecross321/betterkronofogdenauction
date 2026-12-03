import type { SourceValue } from '../../shared/valuation'
import { comparableSales } from './combine.ts'
import { identity, titleQuery, type Lot } from './matching.ts'
import { hour, requestProvider, validPrice, type RequestJson } from './providers.ts'

// Antikt & Konst, Klockor, Smycken, Belysning, furniture, tableware and hobby collectibles.
const leaves = new Set(['1395589', '1395597', '1395598', '1395590', '1395591', '1395592', '1395593', '1395594',
  '1481835', '1395595', '1395588', '1481605'])
const collectibles = /(?<!\p{L})(?:armbandsur|klocka|ur|watch|(?:guld)?(?:halsband|armband|armlänk|kedja|ring|brosch|örhänge|hänge)|ljusstake|vas|skulptur|relief|tavla|målning|litografi|akvarell|fåtölj|stol|bord|lampa|porslin|servis|figur|modellbil|samlarobjekt)\p{L}*(?!\p{L})/iu
const designLeaves = new Set(['1395590', '1395591', '1395592', '1395593', '1395594', '1481835', '1395595'])

export function auctionetKey(lot: Lot) {
  const leaf = lot.leaf_category_id ?? ''
  if (!leaves.has(leaf) || !collectibles.test(lot.title ?? '')) return
  const key = identity(lot, 'auctionet')
  if (!key) return
  const terms = titleQuery(key).split(' ')
  const hasSpecifics = /\d/.test(key) || terms.length >= 3
  if (!hasSpecifics || (designLeaves.has(leaf) && !/\d/.test(key) && terms.length < 4)) return
  return key
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
}

export function hammerPrice(entry: unknown): number | undefined {
  const item = record(entry)
  if (item.state !== 'sold' || item.currency !== 'SEK' || !Array.isArray(item.bids) || !item.bids.length) return
  // The supplied API sample lists highest/latest bids first, with ties possible.
  // Take the maximum valid bid so a change in ordering cannot turn an opening bid into a hammer.
  let hammer = 0
  for (const bid of item.bids) {
    const { amount } = record(bid)
    if (!validPrice(amount)) return
    hammer = Math.max(hammer, amount)
  }
  return hammer
}

export function auctionetSales(body: unknown, lot: Lot, key: string): SourceValue | undefined {
  const { items } = record(body)
  if (!Array.isArray(items)) throw new Error('Invalid Auctionet response')
  const prices = new Map<number, number>()
  for (const entry of items.slice(0, 24)) {
    const item = record(entry)
    if (typeof item.title !== 'string' || typeof item.id !== 'number' || !Number.isSafeInteger(item.id) || item.id < 1) continue
    if (item.state !== 'sold' || item.currency !== 'SEK') continue
    const description = [item.description, item.condition].filter(value => typeof value === 'string').join('\n')
    if (/\b(?:defekt|trasig|as is|untested|not working|ej testad)\b/i.test(description)) continue
    const candidate = { ...lot, title: item.title, description }
    if (identity(candidate, 'auctionet') !== key) continue
    const hammer = hammerPrice(item)
    if (hammer !== undefined) prices.set(item.id, hammer)
  }
  return comparableSales([...prices.values()], 'matchingAuctionetSales')
}

export async function auctionet(
  db: D1Database, lot: Lot, request: RequestJson, clock: () => number, defer?: () => void,
): Promise<SourceValue | undefined> {
  const key = auctionetKey(lot)
  if (!key) return
  const cached = await db.prepare('SELECT source FROM auctionet_cache WHERE query = ? AND expires_at > ?')
    .bind(key, clock()).first<{ source: string | null }>()
  if (cached) return cached.source ? JSON.parse(cached.source) as SourceValue : undefined
  const url = new URL('https://auctionet.com/api/v2/items.json')
  const reference = key.split('|').find(part => part.startsWith('ref '))?.slice(4)
  const q = [titleQuery(key), reference].filter(Boolean).join(' ')
  url.search = new URLSearchParams({ q, is: 'ended', per_page: '24' }).toString()
  const response = await requestProvider(db, 'auctionet', url, body => auctionetSales(body, lot, key), request,
    { Accept: 'application/json' }, clock)
  if (!response) {
    defer?.()
    return
  }
  await db.prepare('INSERT OR REPLACE INTO auctionet_cache VALUES (?, ?, ?)')
    .bind(key, response.data ? JSON.stringify(response.data) : null, clock() + 24 * hour).run()
  return response.data
}
