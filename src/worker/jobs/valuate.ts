import type { Estimate } from '../../shared/valuation'
import type { Env } from '../environment'
import { auctionet } from '../valuation/auctionet'
import { combine } from '../valuation/combine'
import { history, lotColumns } from '../valuation/history'
import { conditionWarning, type Lot } from '../valuation/matching'
import { hour, type RequestJson } from '../valuation/providers'
import { tradera } from '../valuation/tradera'
import { utrop } from '../valuation/utrop'

interface Target extends Lot {
  start_price: number | null
  ends_at: number | null
  sources: string | null
}

export async function runValuations(env: Env, external: boolean, request: RequestJson = fetch, clock = Date.now) {
  const db = env.DB
  const now = clock()
  await db.batch([
    db.prepare(`DELETE FROM valuation_jobs WHERE item_id IN (
      SELECT i.id FROM items i WHERE i.status = 'active' AND i.ends_at <= ?
      AND EXISTS (SELECT 1 FROM valuation_jobs WHERE item_id = i.id) LIMIT 30
    )`).bind(now),
    db.prepare('DELETE FROM item_estimates WHERE item_id IN (SELECT item_id FROM item_estimates WHERE ends_at <= ? LIMIT 30)').bind(now),
    db.prepare(`DELETE FROM auctionet_cache WHERE query IN (
      SELECT query FROM auctionet_cache WHERE expires_at <= ? LIMIT 20
    )`).bind(now),
  ])
  const lease = crypto.randomUUID()
  const { results: jobs } = await db.prepare(`
    UPDATE valuation_jobs SET lease = ?1, lease_until = ?2 WHERE item_id IN (
      SELECT i.id FROM valuation_jobs j CROSS JOIN items i ON i.id = j.item_id
      WHERE i.status = 'active' AND i.title IS NOT NULL AND i.lot_number IS NOT NULL
      AND (i.ends_at > ?3 OR i.ends_at IS NULL) AND j.due_at <= ?3 AND j.lease_until <= ?3
      ORDER BY i.ends_at IS NULL, i.ends_at, i.id LIMIT 2
    ) RETURNING item_id
  `).bind(lease, now + 60_000, now).all<{ item_id: number }>()
  if (!jobs.length) return
  const { results: targets } = await db.prepare(`
    SELECT ${lotColumns}, i.start_price, i.ends_at, v.sources FROM valuation_jobs j
    JOIN items i ON i.id = j.item_id LEFT JOIN item_estimates v ON v.item_id = i.id
    WHERE j.item_id IN (SELECT value FROM json_each(?)) AND j.lease = ?
    ORDER BY i.ends_at IS NULL, i.ends_at, i.id
  `).bind(JSON.stringify(jobs.map(job => job.item_id)), lease).all<Target>()
  for (const lot of targets) {
    try {
      const previous = lot.sources ? JSON.parse(lot.sources) as Estimate['sources'] : {}
      const sources: Estimate['sources'] = { utrop: utrop(lot.start_price), history: await history(db, lot) }
      const live = external && (lot.ends_at === null || lot.ends_at > clock() + 8_000) &&
        await db.prepare(`
          SELECT i.id FROM items i JOIN valuation_jobs j ON j.item_id = i.id AND j.lease = ?
          WHERE i.id = ? AND i.status = 'active' AND (i.ends_at IS NULL OR i.ends_at > ?)
        `)
          .bind(lease, lot.id, clock() + 8_000).first()
      const deferred = new Set<'auctionet' | 'tradera'>()
      if (live) {
        sources.auctionet = await auctionet(db, lot, request, clock, () => { deferred.add('auctionet') })
        sources.tradera = await tradera(env, lot, request, clock, () => { deferred.add('tradera') })
        for (const name of deferred) sources[name] = previous[name]
      }
      const warning = conditionWarning(lot)
      const estimate = combine(sources, warning)
      const base = sources.tradera ? combine({ ...sources, tradera: undefined }, warning) : estimate
      const at = clock()
      const refreshAt = at + (deferred.size ? hour / 4 : 12 * hour)
      const guard = 'EXISTS (SELECT 1 FROM valuation_jobs WHERE item_id = i.id AND lease = ?)'
      const writes: D1PreparedStatement[] = []
      if (estimate) writes.push(db.prepare(`
        INSERT INTO item_estimates (item_id, value, confidence, base_value, base_confidence, sources, ends_at)
        SELECT i.id, ?, ?, ?, ?, ?, i.ends_at FROM items i WHERE i.id = ? AND i.status = 'active'
          AND (i.ends_at > ? OR i.ends_at IS NULL) AND ${guard}
        ON CONFLICT(item_id) DO UPDATE SET value = excluded.value, confidence = excluded.confidence,
          base_value = excluded.base_value, base_confidence = excluded.base_confidence,
          sources = excluded.sources, ends_at = excluded.ends_at
      `).bind(estimate.value, estimate.confidence, base?.value ?? null, base?.confidence ?? null,
        JSON.stringify(estimate.sources), lot.id, at, lease))
      else writes.push(db.prepare(`
        DELETE FROM item_estimates WHERE item_id IN (SELECT i.id FROM items i WHERE i.id = ? AND ${guard})
      `).bind(lot.id, lease))
      writes.push(db.prepare('UPDATE valuation_jobs SET due_at = ?, lease = NULL, lease_until = 0 WHERE item_id = ? AND lease = ?')
        .bind(refreshAt, lot.id, lease))
      await db.batch(writes)
    } catch (error) {
      console.error('Valuation job failed', error instanceof Error ? error.message : '')
      await db.prepare('UPDATE valuation_jobs SET due_at = ?, lease = NULL, lease_until = 0 WHERE item_id = ? AND lease = ?')
        .bind(clock() + hour / 4, lot.id, lease).run()
    }
  }
}
