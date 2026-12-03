import { searchParams } from '../../shared/savedSearch'
import { nextMailDay, takeMailBudget } from '../mail/budget'
import { sendAccountMail } from '../mail/accountMail'
import { currentPrice, filters } from '../api/filters'
import { decodeSearch } from '../api/searches'
import { configuredMailer, invited, publicOrigin, type Account, type Env } from '../environment'
import type { Mailer } from '../mail/smtp'
import { objectPath, ORIGIN } from '../scraper/fetcher'
import { nextAttemptSql } from './mailRetry'

const searchBatch = 3
const eventBatch = 100
const deliveryBatch = 40
const maxRecipients = 2
export const searchNotification = (search: string, item: string) => `'search:' || ${search} || ':' || ${item}`
const activeItem = "i.title IS NOT NULL AND i.lot_number IS NOT NULL AND (i.ends_at IS NULL OR i.ends_at > ?)"

interface Search {
  id: number
  user_id: number
  name: string
  query: string
  start_event: number
  scan_event: number
  revision: number
  delivery: 'instant' | 'digest'
}

export function alertFilter(query: string, name: string, digest = false) {
  const search = decodeSearch(query, name)
  const filter = filters(searchParams(search), digest ? 'all' : 'active', true)
  // An exclusion cannot be checked until the description has been fetched.
  const details = search.exclude ? ' AND (i.description IS NOT NULL OR i.detailed_at IS NOT NULL)' : ''
  const eligible = digest ? 'i.title IS NOT NULL AND i.lot_number IS NOT NULL' : activeItem
  return { where: `${eligible} AND ${filter.where}${details}`, values: filter.values }
}

async function scan(db: D1Database, watermark: number, now: number) {
  const { results: searches } = await db.prepare(`
    SELECT s.id, s.user_id, s.name, s.query, s.delivery, s.scan_event, s.revision,
      CASE WHEN s.delivery = 'digest' THEN MAX(s.start_event, u.digest_start_event) ELSE s.start_event END AS start_event
    FROM saved_searches s JOIN users u ON u.id = s.user_id
    WHERE u.mail_opt_out = 0 AND s.paused = 0 AND s.scan_event < ?
      AND (s.delivery = 'instant' OR u.digest_enabled = 1)
    ORDER BY s.scanned_at, s.id LIMIT ${searchBatch}
  `).bind(watermark).all<Search>()
  if (!searches.length) return
  const slices = await db.batch<{ event: number; item_id: number; matched: number }>(searches.map(search => {
    const digest = search.delivery === 'digest'
    const filter = alertFilter(search.query, search.name, digest)
    return db.prepare(`
      WITH slice AS MATERIALIZED (
        SELECT event, item_id, first_event FROM alert_items WHERE event > ? AND event <= ?
        ORDER BY event LIMIT ${eventBatch}
      )
      SELECT event, item_id, CASE WHEN first_event > ? AND ${filter.where} THEN 1 ELSE 0 END AS matched
      FROM slice JOIN items i ON i.id = slice.item_id ORDER BY event
    `).bind(Math.max(search.scan_event, search.start_event), watermark, search.start_event, ...(digest ? [] : [now]), ...filter.values)
  }))
  await db.batch(searches.flatMap((search, index) => {
    const rows = slices[index].results
    const hits = rows.filter(row => row.matched).map(row => row.item_id)
    const cursor = rows.length < eventBatch ? watermark : rows.at(-1)!.event
    const guard = 's.id = ? AND s.revision = ? AND s.scan_event = ? AND s.paused = 0'
    const identity = [search.id, search.revision, search.scan_event]
    return [
      ...(hits.length ? [db.prepare(`
        INSERT OR IGNORE INTO alert_outbox (search_id, item_id, due_at)
        SELECT s.id, j.value, ? FROM saved_searches s CROSS JOIN json_each(?) j
        WHERE ${guard} AND NOT EXISTS (
          SELECT 1 FROM sent_notifications WHERE user_id = s.user_id
            AND (notification_key = ${searchNotification('s.id', 'j.value')}
              OR (s.delivery = 'digest' AND notification_key = 'digest:match:' || j.value))
        )
      `).bind(now, JSON.stringify(hits), ...identity)] : []),
      db.prepare(`UPDATE saved_searches AS s SET scan_event = ?, scanned_at = ? WHERE ${guard}`)
        .bind(cursor, now, ...identity),
    ]
  }))
}

interface Due {
  search_id: number
  item_id: number
  user_id: number
  name: string
  query: string
  email: string
  language: Account['language']
  revision: number
}

interface Match extends Due {
  title: string
  price: number | null
  ends_at: number | null
  auction_id: string
  lot_number: number
}

async function recheck(db: D1Database, due: Due[], now: number): Promise<Match[]> {
  const searches = new Map<number, Due[]>()
  for (const row of due) {
    const list = searches.get(row.search_id) ?? []
    list.push(row)
    searches.set(row.search_id, list)
  }
  const results = await db.batch<Omit<Match, keyof Due> & { item_id: number }>(
    [...searches.values()].map(rows => {
      const { search_id, query, name, revision } = rows[0]
      const filter = alertFilter(query, name)
      return db.prepare(`
        SELECT i.id AS item_id, i.title, i.ends_at, i.auction_id, i.lot_number, ${currentPrice} AS price
        FROM json_each(?) ids JOIN items i ON i.id = ids.value
        WHERE EXISTS (SELECT 1 FROM saved_searches WHERE id = ? AND revision = ? AND paused = 0 AND delivery = 'instant')
        AND ${filter.where}
      `).bind(JSON.stringify(rows.map(row => row.item_id)), search_id, revision, now, ...filter.values)
    }),
  )
  return [...searches.values()].flatMap((rows, index) => {
    const matches = new Map(results[index].results.map(row => [row.item_id, row]))
    return rows.flatMap(row => {
      const match = matches.get(row.item_id)
      return match ? [{ ...row, ...match }] : []
    })
  })
}

const ids = (rows: Due[]) => JSON.stringify(rows.map(row => [row.search_id, row.item_id, row.revision]))
const listed = `(search_id, item_id) IN (
  SELECT s.id, json_extract(j.value, '$[1]')
  FROM json_each(?) j JOIN saved_searches s ON s.id = json_extract(j.value, '$[0]')
  WHERE s.revision = json_extract(j.value, '$[2]')
)`

function alertMail(origin: string, matches: Match[]) {
  const { email, language } = matches[0]
  const sv = language === 'sv'
  const locale = sv ? 'sv-SE' : 'en-GB'
  const endTime = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Stockholm' })
  const money = new Intl.NumberFormat(locale, { style: 'currency', currency: 'SEK', maximumFractionDigits: 2, minimumFractionDigits: 0 })
  const link = (key: string, id: number) => {
    const url = new URL(origin)
    url.searchParams.set(key, String(id))
    if (!sv) url.searchParams.set('lang', language)
    return url.href
  }
  const items = new Map(matches.map(item => [item.item_id, item]))
  const searches = new Map(matches.map(item => [item.search_id, item.name]))
  const body = [...items.values()].map(item => [
    item.title,
    item.price === null ? (sv ? 'Pris saknas' : 'Price unavailable') : money.format(item.price),
    item.ends_at === null ? (sv ? 'Sluttid saknas' : 'End time unavailable')
      : `${sv ? 'Slutar' : 'Ends'} ${endTime.format(item.ends_at)}`,
    link('item', item.item_id),
    ORIGIN + objectPath(item.auction_id, item.lot_number),
  ].join('\n'))
  body.push([sv ? 'Hantera eller pausa dina sökningar' : 'Manage or pause your searches',
    ...[...searches].map(([id, name]) => `${name}\n${link('account', id)}`),
  ].join('\n'))
  return { to: email, subject: sv ? 'Nya träffar på Auktionsöversikten' : 'New matches on Auction Overview', body: body.join('\n\n') }
}

async function deliver(db: D1Database, origin: string, mailer: Mailer, due: Due[], now: number) {
  const matches = await recheck(db, due, now)
  const matched = new Set(matches.map(row => `${row.search_id}:${row.item_id}`))
  const stale = due.filter(row => !matched.has(`${row.search_id}:${row.item_id}`))
  if (stale.length) {
    await db.prepare(`DELETE FROM alert_outbox WHERE ${listed}
      AND search_id IN (SELECT id FROM saved_searches WHERE paused = 0)`).bind(ids(stale)).run()
  }
  if (!matches.length) return
  const user = matches[0].user_id
  const keys = ids(matches)
  if (!(await takeMailBudget(db, user, now))) {
    await db.prepare(`UPDATE alert_outbox SET due_at = ? WHERE ${listed}`).bind(nextMailDay(now), keys).run()
    return
  }

  try {
    if (!await sendAccountMail(db, user, origin, mailer, alertMail(origin, matches), matches[0].language)) return
  } catch {
    console.error('Alert email could not be sent')
    await db.prepare(`
      UPDATE alert_outbox SET due_at = ${nextAttemptSql},
        attempts = attempts + 1 WHERE ${listed}
    `).bind(now, keys).run()
    return
  }
  // Keep the sent marker even if the search was edited while SMTP was in flight.
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO sent_notifications
      SELECT ?, ${searchNotification("json_extract(value, '$[0]')", "json_extract(value, '$[1]')")}, ? FROM json_each(?)`)
      .bind(user, now, keys),
    db.prepare(`DELETE FROM alert_outbox WHERE (search_id, item_id) IN (
      SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?)
    )`).bind(keys),
  ])
}

async function sendDue(env: Env, now: number, mailer: Mailer | null) {
  const db = env.DB
  const { results } = await db.prepare(`
    SELECT o.search_id, o.item_id, s.user_id, s.name, s.query, s.revision, u.email, u.language
    FROM alert_outbox o JOIN saved_searches s ON s.id = o.search_id JOIN users u ON u.id = s.user_id
    WHERE u.mail_opt_out = 0 AND o.due_at <= ? AND s.paused = 0 AND s.delivery = 'instant' ORDER BY o.due_at, o.search_id, o.item_id LIMIT ${deliveryBatch}
  `).bind(now).all<Due>()
  if (!results.length) return
  const origin = publicOrigin(env)
  if (!origin || !mailer) throw new Error('Alert email requires mail credentials and a public URL')
  const allowed = results.filter(row => invited(env, row.email))
  if (allowed.length !== results.length) {
    await db.prepare(`DELETE FROM alert_outbox WHERE ${listed}`)
      .bind(ids(results.filter(row => !allowed.includes(row)))).run()
  }
  for (const user of [...new Set(allowed.map(row => row.user_id))].slice(0, maxRecipients)) {
    await deliver(db, origin, mailer, allowed.filter(row => row.user_id === user), now)
  }
}

export async function runAlerts(env: Env, now = Date.now(), mailer = configuredMailer(env)) {
  const db = env.DB
  const lease = crypto.randomUUID()
  const state = await db.prepare(`
    UPDATE alert_state SET lease = ?1, lease_until = ?2 WHERE id = 1 AND lease_until <= ?3 AND (
      EXISTS (SELECT 1 FROM saved_searches s JOIN users u ON u.id = s.user_id
        WHERE u.mail_opt_out = 0 AND s.paused = 0 AND (s.delivery = 'instant' OR u.digest_enabled = 1) AND s.scan_event < alert_state.event)
      OR EXISTS (SELECT 1 FROM alert_outbox o JOIN saved_searches s ON s.id = o.search_id
        JOIN users u ON u.id = s.user_id WHERE u.mail_opt_out = 0 AND o.due_at <= ?3 AND s.paused = 0 AND s.delivery = 'instant')
    ) RETURNING event
  `).bind(lease, now + 90_000, now).first<{ event: number }>()
  if (!state) return
  try {
    await scan(db, state.event, now)
    await sendDue(env, now, mailer)
  } finally {
    await db.prepare('UPDATE alert_state SET lease = NULL, lease_until = 0 WHERE id = 1 AND lease = ?').bind(lease).run()
  }
}
