import { stockholmDay, stockholmHour } from '../../shared/stockholm'
import { nextMailDay, takeMailBudget } from '../mail/budget'
import { sendAccountMail } from '../mail/accountMail'
import { currentPrice, displayPrice } from '../api/filters'
import { configuredMailer, invited, publicOrigin, type Account, type Env } from '../environment'
import { traderaEnabled } from '../valuation/tradera'
import { valuationFields, valuationJoins } from '../valuation/view'
import { alertFilter, searchNotification } from './alerts'
import { lotMail, notificationLease, type MailLot } from './lotMail'
import { mailRetryTime } from './mailRetry'

const finished = Number.MAX_SAFE_INTEGER
const matchLimit = 24
interface Recipient extends Account {
  digest_day: string
  digest_start_event: number
  digest_cutoff: number
}
interface Match extends MailLot { search_id: number; name: string }
type Deal = MailLot & { value: number }

async function matches(db: D1Database, user: Recipient) {
  const { results: searches } = await db.prepare(`SELECT id, name, query FROM saved_searches
    WHERE user_id = ? AND delivery = 'digest' AND paused = 0 ORDER BY id LIMIT 12`)
    .bind(user.id).all<{ id: number; name: string; query: string }>()
  if (!searches.length) return []
  const statements = searches.map(search => {
    const filter = alertFilter(search.query, search.name, true)
    return db.prepare(`
      SELECT i.id, i.title, i.ends_at, ${displayPrice} AS price, ? AS search_id, ? AS name
      FROM alert_outbox o JOIN items i ON i.id = o.item_id JOIN alert_items a ON a.item_id = i.id
      WHERE o.search_id = ? AND a.first_event > ? AND a.first_event <= ? AND ${filter.where}
      AND NOT EXISTS (SELECT 1 FROM sent_notifications WHERE user_id = ? AND notification_key = 'digest:match:' || i.id)
      ORDER BY o.item_id LIMIT ${matchLimit}
    `).bind(search.id, search.name, search.id, user.digest_start_event, user.digest_cutoff, ...filter.values, user.id)
  })
  const rows = (await db.batch<Match>(statements)).flatMap(result => result.results)
  const selected = new Set<number>()
  for (const row of rows.sort((a, b) => a.id - b.id)) {
    if (selected.size === matchLimit) break
    selected.add(row.id)
  }
  return rows.filter(row => selected.has(row.id))
}

function highlights(env: Env, user: number, now: number) {
  const estimate = valuationFields(traderaEnabled(env))
  return env.DB.batch<Deal>([
    env.DB.prepare(`
      SELECT i.id, i.title, i.ends_at, ${currentPrice} AS price
      FROM favorites f JOIN items i ON i.id = f.item_id WHERE f.user_id = ?1 AND f.removed = 0
        AND i.status = 'active' AND i.title IS NOT NULL AND i.ends_at > ?2 AND i.ends_at <= ?2 + 86400000
        AND NOT EXISTS (SELECT 1 FROM sent_notifications WHERE user_id = ?1 AND notification_key = 'digest:end:' || i.id)
      ORDER BY i.ends_at, i.id
    `).bind(user, now),
    env.DB.prepare(`
      SELECT i.id, i.title, i.ends_at, ${currentPrice} AS price, ${estimate.value} AS value
      FROM items i ${valuationJoins('?1', '?2')}
      WHERE i.status = 'active' AND i.title IS NOT NULL AND (i.ends_at IS NULL OR i.ends_at > ?2)
        AND (v.item_id IS NOT NULL OR m.item_id IS NOT NULL)
        AND ${estimate.confidence} IN ('medium', 'high') AND ${currentPrice} >= 0 AND ${currentPrice} < ${estimate.value}
        AND NOT EXISTS (SELECT 1 FROM sent_notifications WHERE user_id = ?1 AND notification_key = 'digest:deal:' || i.id)
      ORDER BY 1.0 * ${currentPrice} / (${estimate.value}), i.id LIMIT 5
    `).bind(user, now),
  ])
}

export async function runDigest(env: Env, clock = Date.now, mailer = configuredMailer(env)) {
  const now = clock()
  if (stockholmHour(now) < 8) return
  const day = stockholmDay(now)
  const origin = publicOrigin(env)
  if (!origin || !mailer) return
  const db = env.DB
  await notificationLease(db, 'digest', now, async () => {
    let user = await db.prepare(`
      SELECT id, email, language, digest_day, digest_start_event, digest_cutoff FROM users
      WHERE mail_opt_out = 0 AND digest_enabled = 1 AND (digest_day < ?1 OR (digest_day = ?1 AND digest_due_at <= ?2))
      ORDER BY CASE WHEN digest_day < ?1 THEN 0 ELSE digest_due_at END, id LIMIT 1
    `).bind(day, now).first<Recipient>()
    if (!user) return
    if (user.digest_day < day) {
      user = await db.prepare(`
        UPDATE users SET digest_day = ?, digest_cutoff = (SELECT event FROM alert_state WHERE id = 1),
          digest_due_at = ?, digest_attempts = 0 WHERE id = ? AND digest_enabled = 1
        RETURNING id, email, language, digest_day, digest_start_event, digest_cutoff
      `).bind(day, now, user.id).first<Recipient>()
      if (!user) return
    }
    const { id } = user
    const schedule = (at: number) => db.prepare('UPDATE users SET digest_due_at = ? WHERE id = ? AND digest_day = ?')
      .bind(at, id, day)
    if (!invited(env, user.email)) {
      await schedule(finished).run()
      return
    }
    const behind = await db.prepare(`SELECT id FROM saved_searches WHERE user_id = ? AND paused = 0 AND delivery = 'digest'
      AND scan_event < ? AND start_event < ? LIMIT 1`).bind(id, user.digest_cutoff, user.digest_cutoff).first()
    if (behind && user.digest_start_event < user.digest_cutoff) {
      await schedule(now + 60_000).run()
      return
    }
    const [hits, [ends, deals]] = await Promise.all([matches(db, user), highlights(env, id, now)])
    const { sv, money, lines } = lotMail(origin, user.language)
    const lots = new Map<number, { item: MailLot; details: Set<string> }>()
    const keys = new Set<string>()
    const append = (item: MailLot, key: string, detail: string) => {
      const entry = lots.get(item.id) ?? { item, details: new Set<string>() }
      entry.details.add(detail)
      lots.set(item.id, entry)
      keys.add('digest:' + key + ':' + item.id)
    }
    for (const hit of hits) append(hit, 'match', (sv ? 'Ny träff i ' : 'New match for ') + hit.name)
    for (const item of ends.results) append(item, 'end', sv ? 'Favorit slutar inom 24 timmar' : 'Favourite ends within 24 hours')
    for (const item of deals.results) append(item, 'deal', (sv ? 'Under värderingen ' : 'Below the estimate of ') + money(item.value))
    if (!lots.size) {
      await schedule(finished).run()
      return
    }
    if (!(await takeMailBudget(db, id, now, 'digest'))) {
      await schedule(nextMailDay(now)).run()
      return
    }
    const stillEnabled = await db.prepare('SELECT id FROM users WHERE id = ? AND digest_enabled = 1 AND digest_start_event = ?')
      .bind(id, user.digest_start_event).first()
    if (!stillEnabled) return
    try {
      if (!await sendAccountMail(db, id, origin, mailer, {
        to: user.email, subject: sv ? 'Din dagliga auktionsöversikt' : 'Your daily auction digest',
        body: [...lots.values()].map(({ item, details }) => lines(item, [...details])).join('\n\n'),
      }, user.language)) return
    } catch {
      console.error('Digest email could not be sent')
      await db.prepare(`UPDATE users SET digest_due_at = ${mailRetryTime('digest_attempts')},
        digest_attempts = digest_attempts + 1 WHERE id = ? AND digest_day = ?`).bind(clock(), id, day).run()
      return
    }
    const sentAt = clock()
    const matchIds = JSON.stringify([...new Set(hits.map(hit => hit.id))])
    await db.batch([
      db.prepare('INSERT OR IGNORE INTO sent_notifications SELECT ?, value, ? FROM json_each(?)')
        .bind(id, sentAt, JSON.stringify([...keys])),
      db.prepare(`INSERT OR IGNORE INTO sent_notifications
        SELECT ?1, ${searchNotification('o.search_id', 'o.item_id')}, ?2
        FROM alert_outbox o JOIN saved_searches s ON s.id = o.search_id
        WHERE s.user_id = ?1 AND s.delivery = 'digest' AND o.item_id IN (SELECT value FROM json_each(?3))
        UNION ALL
        SELECT ?1, value, ?2 FROM json_each(?4)
      `).bind(id, sentAt, matchIds, JSON.stringify(hits.map(hit => 'search:' + hit.search_id + ':' + hit.id))),
      db.prepare(`DELETE FROM alert_outbox WHERE search_id IN (SELECT id FROM saved_searches WHERE user_id = ? AND delivery = 'digest')
        AND item_id IN (SELECT value FROM json_each(?))`).bind(id, matchIds),
      schedule(finished),
    ])
  })
}
