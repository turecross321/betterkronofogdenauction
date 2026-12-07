import { auctionPath, scrape, type Scrape } from '../scraper/fetcher'
import { parseLiveData, parseLivePath } from '../scraper/live'
import { closeItems } from './closeItems'
import { recordFailure, recordSuccess } from './state'

const scriptPath = auctionPath('w2.Live_js', {
  inAuctionId: 'WEB', inCompanyId: 'KFM', inSiteLang: 'SWEDISH',
})
const END_JITTER = 20_000

interface Baseline {
  last_count: number | null
  last_success_at: number | null
  catalogue_count: number | null
  catalogue_seen_at: number | null
}

export async function syncLive(db: D1Database, request: Scrape = scrape, now = Date.now): Promise<boolean> {
  const attempt = now()
  try {
    const script = await request(scriptPath)
    const data = await request(parseLivePath(script.text))
    const rows = parseLiveData(data.text)
    const observed = data.receivedAt
    const baseline = await db.prepare(`
      SELECT s.last_count, s.last_success_at, a.item_count AS catalogue_count, a.last_seen AS catalogue_seen_at
      FROM (SELECT 1) LEFT JOIN sync_state s ON s.source = 'live' LEFT JOIN auctions a ON a.id = 'WEB'
    `).first<Baseline>()
    const freshCatalogue = baseline?.catalogue_seen_at != null
      && baseline.catalogue_seen_at > (baseline.last_success_at ?? 0)
    const knownCount = baseline?.last_count ?? baseline?.catalogue_count ?? 0
    const corroborated = freshCatalogue && baseline.catalogue_count === rows.length
    if (!rows.length || (rows.length < Math.ceil(knownCount * 0.75) && !corroborated)) {
      throw new Error(`Implausible live row count (${rows.length}, previous ${knownCount})`)
    }

    const entries = JSON.stringify(rows.map(row => [
      row.id, row.auctionId, row.bid, row.startPrice, Number(row.underReserve), Number(row.buyNow), row.stopLevel,
      observed + row.remainingSeconds * 1_000, row.hidden ? 'hidden' : 'active',
    ]))
    const stillOpen = JSON.stringify(rows.filter(row => row.remainingSeconds > 0 && !row.hidden).map(row => row.id))
    const gate = `NOT EXISTS (SELECT 1 FROM sync_state WHERE source = 'live' AND last_attempt_at >= ?1)`
    await db.batch([
      db.prepare(`
        INSERT OR IGNORE INTO auctions(id) SELECT value FROM json_each(?2) WHERE ${gate}
      `).bind(observed, JSON.stringify([...new Set(rows.map(row => row.auctionId))])),
      db.prepare(`
        INSERT INTO items(id, auction_id, bid, start_price, under_reserve, buy_now, stop_level, ends_at, status, first_seen)
        SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'),
          json_extract(value, '$[3]'), json_extract(value, '$[4]'), json_extract(value, '$[5]'),
          json_extract(value, '$[6]'), json_extract(value, '$[7]'), json_extract(value, '$[8]'), ?1
        FROM json_each(?2) WHERE ${gate}
        ON CONFLICT(id) DO UPDATE SET
          bid = excluded.bid, start_price = excluded.start_price, under_reserve = excluded.under_reserve,
          buy_now = excluded.buy_now, stop_level = excluded.stop_level,
          outcome = CASE WHEN items.status = 'closed' AND excluded.ends_at > ?1
            THEN 'unknown' ELSE items.outcome END,
          final_price = CASE WHEN items.status = 'closed' AND excluded.ends_at > ?1
            THEN NULL ELSE items.final_price END,
          ends_at = CASE
            WHEN excluded.ends_at = ?1 THEN MIN(COALESCE(items.ends_at, ?1), ?1)
            WHEN items.ends_at IS NULL OR ABS(items.ends_at - excluded.ends_at) > ?3
              OR items.status = 'closed' OR (items.bid IS NOT excluded.bid AND excluded.ends_at > items.ends_at)
            THEN excluded.ends_at ELSE items.ends_at END,
          status = CASE WHEN items.status = 'closed' AND excluded.ends_at = ?1
            THEN items.status ELSE excluded.status END
        WHERE items.auction_id = excluded.auction_id AND (
          (items.status IS NOT excluded.status AND (items.status != 'closed' OR excluded.ends_at > ?1))
          OR (items.status != 'closed' AND excluded.ends_at = ?1 AND items.ends_at > ?1)
          OR (excluded.ends_at > ?1 AND (items.status = 'closed' OR ABS(items.ends_at - excluded.ends_at) > ?3))
          OR items.ends_at IS NULL OR items.bid IS NOT excluded.bid OR items.start_price IS NOT excluded.start_price
          OR items.under_reserve IS NOT excluded.under_reserve OR items.buy_now IS NOT excluded.buy_now
          OR items.stop_level IS NOT excluded.stop_level
        )
      `).bind(observed, entries, END_JITTER),
      db.prepare(`
        DELETE FROM results WHERE item_id IN (
          SELECT i.id FROM json_each(?2) live CROSS JOIN items i ON i.id = live.value WHERE i.status = 'active'
        ) AND ${gate}
      `).bind(observed, stillOpen),
      // A new price is timed when first seen. Reading the lot page later replaces that with the bid's own time.
      db.prepare(`
        INSERT OR IGNORE INTO bid_history(item_id, amount, bid_at)
        SELECT i.id, i.bid, ?1 FROM json_each(?2) live CROSS JOIN items i ON i.id = json_extract(live.value, '$[0]')
        WHERE i.bid > 0 AND ${gate}
      `).bind(observed, entries),
      ...closeItems(db, observed, stillOpen),
      recordSuccess(db, 'live', observed, rows.length),
    ])
    return true
  } catch (error) {
    await recordFailure(db, 'live', attempt, error).run()
    return false
  }
}
