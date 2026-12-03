import { searchParams } from '../../shared/savedSearch'
import type { SourceName } from '../../shared/valuation'
import { nextMailDay, takeMailBudget } from '../mail/budget'
import { sendAccountMail } from '../mail/accountMail'
import { currentPrice, filters } from '../api/filters'
import { decodeSearch } from '../api/searches'
import { configuredMailer, invited, publicOrigin, type Account, type Env } from '../environment'
import { objectPath, ORIGIN } from '../scraper/fetcher'
import { traderaEnabled } from '../valuation/tradera'
import { estimateFromRow, valuationFields, valuationJoins, type EstimateRow } from '../valuation/view'
import { nextAttemptSql } from './mailRetry'

interface Recipient {
  user_id: number
  email: string
  language: Account['language']
  search_id: number | null
  category_id: string | null
  query: string | null
  name: string | null
  revision: number | null
}

interface Deal extends EstimateRow {
  id: number
  title: string
  auctionId: string
  lotNumber: number
  startPrice: number | null
  price: number
  hasBid: number
  endsAt: number
}

function findDeal(env: Env, row: Recipient, now: number, item: number | null = null) {
  const search = row.query && row.name ? decodeSearch(row.query, row.name) : null
  if (row.search_id !== null && !search) return Promise.resolve(null)
  const scoped = search ? filters(searchParams(search), 'active', true) : null
  const money = valuationFields(traderaEnabled(env))
  const market = `json_type(${money.sources}, '$.history') IS NOT NULL OR json_type(${money.sources}, '$.auctionet') IS NOT NULL
    OR json_type(${money.sources}, '$.tradera') IS NOT NULL`
  return env.DB.prepare(`
    SELECT i.id, i.title, i.auction_id AS auctionId, i.lot_number AS lotNumber, i.start_price AS startPrice,
      i.ends_at AS endsAt, COALESCE(i.bid, 0) > 0 AS hasBid, ${currentPrice} AS price,
      ${money.value} AS estimateValue, ${money.confidence} AS confidence, ${money.sources} AS sources, m.value AS manualValue
    FROM alert_prefs p JOIN items i ON i.status = 'active' AND i.ends_at > ?2
      AND i.ends_at <= ?2 + p.ends_within_minutes * 60000
    ${valuationJoins('?1', '?2')}
    LEFT JOIN deal_outbox o ON o.item_id = i.id AND o.user_id = p.user_id
    WHERE p.user_id = ?1 AND p.enabled = 1 AND p.saved_search_id IS ?3 AND p.category_id IS ?4
      AND (p.saved_search_id IS NULL OR EXISTS (SELECT 1 FROM saved_searches WHERE id = p.saved_search_id AND user_id = ?1 AND revision = ?5))
      AND (p.category_id IS NULL OR p.category_id IN (i.category_id, i.leaf_category_id))
      AND (?6 IS NULL OR i.id = ?6) AND i.title IS NOT NULL AND i.lot_number IS NOT NULL
      AND (m.value IS NOT NULL OR (${money.confidence} IN ('medium', 'high') AND (${market})))
      AND ${currentPrice} >= 0 AND 100.0 * ${currentPrice} < p.max_bid_percent * ${money.value}
      AND (o.due_at IS NULL OR o.due_at <= ?2)
      AND NOT EXISTS (SELECT 1 FROM sent_notifications WHERE user_id = ?1 AND notification_key = 'deal:' || i.id)
      ${scoped ? 'AND ' + scoped.where : ''}
      ${search?.exclude ? 'AND (i.description IS NOT NULL OR i.detailed_at IS NOT NULL)' : ''}
    ORDER BY i.ends_at, i.id LIMIT 1
  `).bind(row.user_id, now, row.search_id, row.category_id, row.revision, item, ...(scoped?.values ?? [])).first<Deal>()
}

const sourceNames: Record<SourceName, [string, string]> = {
  utrop: ['Utrop', 'Starting price'], history: ['Tidigare försäljningar', 'Local sold lots'],
  auctionet: ['Auctionet', 'Auctionet'], tradera: ['Tradera', 'Tradera'], manual: ['Egen värdering', 'Your valuation'],
}

function dealMail(origin: string, row: Recipient, deal: Deal, now: number) {
  const sv = row.language === 'sv'
  const money = new Intl.NumberFormat(sv ? 'sv-SE' : 'en-GB', { style: 'currency', currency: 'SEK', maximumFractionDigits: 2, minimumFractionDigits: 0 })
  const estimate = estimateFromRow(deal, deal.startPrice)!
  const sources = Object.entries(estimate.sources).flatMap(([name, source]) => source
    ? [`${sourceNames[name as SourceName][sv ? 0 : 1]} ${money.format(source.value)}`] : [])
  const minutes = Math.ceil((deal.endsAt - now) / 60_000)
  const remaining = minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`
  const url = new URL(origin)
  url.searchParams.set('item', String(deal.id))
  if (!sv) url.searchParams.set('lang', 'en')
  return {
    to: row.email,
    subject: sv ? 'Auktion under värderingen' : 'Auction below estimate',
    body: [
      deal.title,
      `${deal.hasBid ? (sv ? 'Aktuellt bud' : 'Current bid') : (sv ? 'Startpris' : 'Starting price')} ${money.format(deal.price)}`,
      `${sv ? 'Uppskattat värde' : 'Estimated value'} ${money.format(estimate.value)}`,
      `${sv ? 'Källor' : 'Sources'}: ${sources.join(', ')}`,
      `${sv ? 'Tid kvar' : 'Time left'} ${remaining}`,
      sv ? 'Avgifter ingår inte.' : 'Fees are not included.',
      url.href,
      ORIGIN + objectPath(deal.auctionId, deal.lotNumber),
    ].join('\n'),
  }
}

export async function runDealAlerts(env: Env, clock = Date.now, mailer = configuredMailer(env)) {
  const origin = publicOrigin(env)
  if (!origin || !mailer) return
  const db = env.DB
  const now = clock()
  const lease = crypto.randomUUID()
  const state = await db.prepare(`
    UPDATE deal_alert_state SET lease = ?, lease_until = ? WHERE id = 1 AND lease_until <= ?
      AND EXISTS (SELECT 1 FROM alert_prefs WHERE enabled = 1) RETURNING id
  `).bind(lease, now + 90_000, now).first()
  if (!state) return
  try {
    const { results: recipients } = await db.prepare(`
      SELECT p.user_id, u.email, u.language, p.saved_search_id AS search_id, p.category_id, s.name, s.query, s.revision
      FROM alert_prefs p JOIN users u ON u.id = p.user_id
      LEFT JOIN saved_searches s ON s.id = p.saved_search_id AND s.user_id = p.user_id
      WHERE p.enabled = 1 AND u.mail_opt_out = 0 ORDER BY p.scanned_at, p.user_id LIMIT 2
    `).all<Recipient>()
    for (const row of recipients) {
      await db.prepare('UPDATE alert_prefs SET scanned_at = ? WHERE user_id = ?').bind(clock(), row.user_id).run()
      if (!invited(env, row.email)) continue
      const current = await findDeal(env, row, clock())
      if (!current) continue
      const key = [row.user_id, current.id] as const
      const at = clock()
      await db.prepare('INSERT OR IGNORE INTO deal_outbox (user_id, item_id, due_at) VALUES (?, ?, ?)').bind(...key, at).run()
      if (!(await takeMailBudget(db, row.user_id, at, true))) {
        await db.prepare('UPDATE deal_outbox SET due_at = ? WHERE user_id = ? AND item_id = ?').bind(nextMailDay(at), ...key).run()
        continue
      }
      const checkedAt = clock()
      const checked = await findDeal(env, row, checkedAt, current.id)
      if (!checked) continue
      try {
        if (!await sendAccountMail(db, row.user_id, origin, mailer, dealMail(origin, row, checked, checkedAt), row.language)) continue
      } catch {
        console.error('Under-value email could not be sent')
        await db.prepare(`UPDATE deal_outbox SET due_at = ${nextAttemptSql}, attempts = attempts + 1
          WHERE user_id = ? AND item_id = ?`).bind(checkedAt, ...key).run()
        continue
      }
      await db.batch([
        db.prepare('INSERT OR IGNORE INTO sent_notifications VALUES (?, ?, ?)').bind(row.user_id, `deal:${current.id}`, checkedAt),
        db.prepare('DELETE FROM deal_outbox WHERE user_id = ? AND item_id = ?').bind(...key),
      ])
    }
  } finally {
    await db.prepare('UPDATE deal_alert_state SET lease = NULL, lease_until = 0 WHERE id = 1 AND lease = ?').bind(lease).run()
  }
}
