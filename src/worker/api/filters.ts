import { warningTags, type FeedStatus } from '../../shared/feed'
import { ftsSearchPhrase, isShortTerm, searchTerms, wholeWord } from '../../shared/searchText'

export class InvalidQuery extends Error {}

export function choice<T extends string>(options: readonly T[], value: string | null, fallback: T): T {
  if (value === null) return fallback
  if (!(options as readonly string[]).includes(value)) throw new InvalidQuery()
  return value as T
}

export function integer(value: string): number {
  const parsed = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed)) throw new InvalidQuery()
  return parsed
}

export const visible = "i.status IN ('active', 'closed')"
export const finalPrice = "CASE WHEN i.status = 'closed' AND i.outcome != 'unsold' THEN i.final_price END"
export const currentPrice = 'COALESCE(NULLIF(i.bid, 0), i.start_price)'
export const displayPrice = `CASE WHEN i.status = 'closed' THEN ${finalPrice} ELSE ${currentPrice} END`

export function statusFilter(status: FeedStatus): string {
  if (status === 'all') return visible
  return `${visible} AND i.status = '${status === 'active' ? 'active' : 'closed'}'`
}

// Feed, price summary and alert scans use the same predicates and indexes.
export function filters(params: URLSearchParams, status: FeedStatus, bounded = false) {
  const clauses = [statusFilter(status)]
  const values: (string | number)[] = []
  for (const [key, excluded] of [['q', false], ['exclude', true]] as const) {
    const query = params.get(key) ?? ''
    const terms = searchTerms(query)
    if (query.length > 200 || terms.length > 12) throw new InvalidQuery()
    const long = terms.filter(term => !isShortTerm(term))
    for (const [table, phrases] of [
      ['items_fts', long.map(ftsSearchPhrase)],
      ['items_words', terms.filter(isShortTerm).filter(wholeWord).map(term => `"${term}"`)],
    ] as const) {
      if (!phrases.length) continue
      const match = bounded
        ? `${excluded ? 'NOT ' : ''}EXISTS (SELECT 1 FROM ${table} WHERE rowid = i.id AND ${table} MATCH ?)`
        : `i.id ${excluded ? 'NOT IN' : 'IN'} (SELECT rowid FROM ${table} WHERE ${table} MATCH ?)`
      clauses.push(match)
      values.push(phrases.join(excluded ? ' OR ' : ' AND '))
    }
    if (!excluded && terms.some(term => isShortTerm(term) && !wholeWord(term))) clauses.push('0')
  }

  const category = params.get('category')
  if (category) {
    clauses.push('(i.category_id = ? OR i.leaf_category_id = ?)')
    values.push(category, category)
  }
  const county = params.get('county')
  if (county) {
    clauses.push('i.location_id IN (SELECT id FROM locations WHERE county = ?)')
    values.push(county)
  }
  const maxPrice = params.get('maxPrice')
  if (maxPrice !== null) {
    clauses.push(`${status === 'active' ? currentPrice : displayPrice} <= ?`)
    values.push(integer(maxPrice))
  }
  if (choice(['0', '1'], params.get('shipping'), '0') === '1') clauses.push('i.shipping_offered = 1')
  for (const warning of new Set(params.getAll('warning'))) {
    if (warning === 'defects') continue // Retired filter: old links must keep working.
    if (!(warningTags as readonly string[]).includes(warning)) throw new InvalidQuery()
    clauses.push('EXISTS (SELECT 1 FROM json_each(i.warning_tags) WHERE value = ?)')
    values.push(warning)
  }
  return { where: clauses.join(' AND '), values }
}
