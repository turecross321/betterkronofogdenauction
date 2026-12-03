import { comparableSales } from './combine.ts'
import { historyFamily, identity, titleQuery, type Lot } from './matching.ts'

export const lotColumns = `i.id, i.title, i.description,
  COALESCE(i.category_id, (SELECT parent_id FROM categories WHERE id = i.leaf_category_id)) AS category_id,
  i.leaf_category_id, i.regnr, i.warning_tags`

export interface Sale extends Lot {
  final_price: number
  auction_id: string
  sold_at: number | null
}

export async function historyCandidates(db: D1Database, item: Lot, key: string): Promise<Sale[]> {
  const title = titleQuery(key)
  const terms = title.split(' ').filter(term => term.length >= 3).sort((a, b) => b.length - a.length)
  const anchor = terms[0]
  if (!anchor) return []
  const term = title.includes('playstation') ? '("playstation" OR "ps5" OR "play station")' : '"' + anchor + '"'
  const { results } = await db.prepare(
    'SELECT ' + lotColumns + ', i.final_price, i.auction_id, COALESCE(i.ends_at, r.closed_at) AS sold_at ' +
    'FROM items_fts JOIN items i ON i.id = items_fts.rowid ' +
    'LEFT JOIN results r ON r.item_id = i.id ' +
    "WHERE items_fts MATCH ? AND i.status = 'closed' AND i.outcome = 'sold' AND i.final_price > 0 AND i.id != ? " +
    'AND (i.category_id IS ? OR i.leaf_category_id = ?) ' +
    'ORDER BY COALESCE(i.ends_at, r.closed_at, 0) DESC, i.id DESC LIMIT 32',
  ).bind('title : ' + term, item.id, item.category_id, item.leaf_category_id).all<Sale>()
  return results
}

export function matchingSales(lot: Lot, key: string, candidates: Sale[]) {
  const family = historyFamily(lot)
  if (!family) return []
  return candidates.filter(candidate => historyFamily(candidate) === family && identity(candidate, 'history') === key)
}

export async function localSales(db: D1Database, lot: Lot): Promise<Sale[]> {
  const key = identity(lot, 'history')
  if (!key || !historyFamily(lot)) return []
  return matchingSales(lot, key, await historyCandidates(db, lot, key))
}

export async function history(db: D1Database, lot: Lot) {
  const matches = await localSales(db, lot)
  if (new Set(matches.map(match => match.auction_id)).size < 2) return
  return comparableSales(matches.map(match => match.final_price), 'matchingLocalSales')
}
