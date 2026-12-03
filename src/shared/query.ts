import { foldSearchText, isShortTerm, normalizeSearchText } from './searchText'
import type { ItemQuery, Point, SearchableItem } from './types'

export function validPoint(value: unknown): value is Point {
  if (!value || typeof value !== 'object' || !('lat' in value) || !('lng' in value)) return false
  return typeof value.lat === 'number' && Math.abs(value.lat) <= 90
    && typeof value.lng === 'number' && Math.abs(value.lng) <= 180
}

export function haversineKm(from: Point, to: Point): number {
  const radians = Math.PI / 180
  const a = Math.sin((to.lat - from.lat) * radians / 2) ** 2
    + Math.cos(from.lat * radians) * Math.cos(to.lat * radians)
    * Math.sin((to.lng - from.lng) * radians / 2) ** 2
  return 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, a)))
}

const fold = (value: string) => value.normalize('NFC').toLowerCase()

export function matchesQuery(item: SearchableItem, query: ItemQuery): boolean {
  const fields = [item.title, item.description, item.itemNumber, item.location?.address]
  const text = fields.map(value => normalizeSearchText(value ?? '')).join('\n')
  const words = new Set(foldSearchText(fields.join('\n')).match(/[\p{L}\p{M}\p{N}]+/gu))
  const terms = (words: string[] = []) => words.map(normalizeSearchText).filter(Boolean)
  const includes = (word: string) => isShortTerm(word) ? words.has(word) : text.includes(word)
  const any = terms(query.any)
  if (!terms(query.all).every(includes) || (any.length > 0 && !any.some(includes))
    || terms(query.exclude).some(includes)) return false

  const price = item.bid && item.bid > 0 ? item.bid : item.startPrice
  if (query.maxPrice !== undefined && (price === null || price > query.maxPrice)) return false
  if (query.county && fold(item.location?.county ?? '') !== fold(query.county)) return false
  if (query.category && !item.categoryIds.includes(query.category)) return false
  if (query.distance) {
    const { lat, lng } = item.location ?? {}
    if (lat == null || lng == null || haversineKm(query.distance.from, { lat, lng }) > query.distance.maxKm) return false
  }
  return true
}
