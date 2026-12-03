import { MINUTE, queueOutcomes } from './queue'

// Keep recently elapsed lots active while a last-second extension can still appear.
const CLOSE_GRACE = 2 * MINUTE

export function closeItems(db: D1Database, observedAt: number, stillOpen: string): D1PreparedStatement[] {
  const cutoff = observedAt - CLOSE_GRACE
  const eligible = `
    status = 'active' AND ends_at <= ?1
    AND id NOT IN (SELECT value FROM json_each(?2))
    AND NOT EXISTS (SELECT 1 FROM sync_state WHERE source = 'live' AND last_attempt_at >= ?3)
  `
  return [
    db.prepare(`
      INSERT INTO results(item_id, auction_id, title, category_id, location_id,
        start_price, under_reserve, closed_at)
      SELECT id, auction_id, title, COALESCE(leaf_category_id, category_id), location_id,
        start_price, under_reserve, ends_at FROM items WHERE ${eligible}
      ON CONFLICT(item_id) DO NOTHING
    `).bind(cutoff, stillOpen, observedAt),
    queueOutcomes(db, eligible, [cutoff, stillOpen, observedAt]),
    db.prepare(`UPDATE items SET status = 'closed' WHERE ${eligible}`).bind(cutoff, stillOpen, observedAt),
  ]
}
