import { Hono } from 'hono'
import type { MailPreferences } from '../../shared/planning'
import { readJson, type App } from './auth'
import { integer, InvalidQuery, visible } from './filters'

export const favoriteApi = new Hono<App>()
favoriteApi.onError((error, c) => {
  if (error instanceof InvalidQuery) return c.json({ error: 'invalid_search' }, 400)
  console.error('Favourite preferences request failed')
  return c.json({ error: 'account_error' }, 500)
})

favoriteApi.put('/favorites/:id', async c => {
  const item = integer(c.req.param('id'))
  const user = c.get('account')!.id
  const row = await c.env.DB.prepare(`
    INSERT INTO favorites (user_id, item_id)
    SELECT ?1, i.id FROM items i WHERE i.id = ?2 AND ${visible}
      AND ((SELECT count(*) FROM favorites WHERE user_id = ?1 AND removed = 0) < 60
        OR EXISTS (SELECT 1 FROM favorites WHERE user_id = ?1 AND item_id = ?2 AND removed = 0))
    ON CONFLICT(user_id, item_id) DO UPDATE SET removed = 0
    RETURNING item_id
  `).bind(user, item).first()
  if (row) return c.body(null, 204)
  const exists = await c.env.DB.prepare(`SELECT 1 FROM items i WHERE id = ? AND ${visible}`).bind(item).first()
  return exists ? c.json({ error: 'favorite_limit' }, 409) : c.notFound()
})

favoriteApi.delete('/favorites/:id', async c => {
  await c.env.DB.prepare('UPDATE favorites SET removed = 1 WHERE user_id = ? AND item_id = ? AND removed = 0')
    .bind(c.get('account')!.id, integer(c.req.param('id'))).run()
  return c.body(null, 204)
})

favoriteApi.patch('/favorites/:id', async c => {
  const maxPrice = (await readJson(c))?.maxPrice
  if (maxPrice !== null && (typeof maxPrice !== 'number' || !Number.isSafeInteger(maxPrice) || maxPrice < 0)) throw new InvalidQuery()
  const raised = '(?1 > COALESCE(max_price, max_previous))'
  const row = await c.env.DB.prepare(`
    UPDATE favorites SET max_price = ?1, max_previous = COALESCE(?1, max_previous),
      max_revision = max_revision + CASE WHEN ${raised} THEN 1 ELSE 0 END,
      max_wait_for_crossing = CASE WHEN ${raised}
        THEN COALESCE((SELECT bid > ?1 FROM items WHERE id = ?3), 0)
        WHEN ?1 IS NOT NULL AND COALESCE((SELECT bid FROM items WHERE id = ?3), 0) <= ?1 THEN 0
        ELSE max_wait_for_crossing END
    WHERE user_id = ?2 AND item_id = ?3 AND removed = 0 RETURNING max_price
  `).bind(maxPrice, c.get('account')!.id, integer(c.req.param('id'))).first()
  return row ? c.json({ maxPrice }) : c.notFound()
})

const preferences = 'favorite_end_minutes AS favoriteEndMinutes, digest_enabled AS digestEnabled, mail_opt_out AS mailOptOut'
type Row = Omit<MailPreferences, 'digestEnabled' | 'mailOptOut'> & { digestEnabled: number; mailOptOut: number }
const view = (row: Row): MailPreferences => ({ ...row, digestEnabled: Boolean(row.digestEnabled), mailOptOut: Boolean(row.mailOptOut) })

favoriteApi.get('/mail-preferences', async c => {
  const row = await c.env.DB.prepare('SELECT ' + preferences + ' FROM users WHERE id = ?')
    .bind(c.get('account')!.id).first<Row>()
  return row ? c.json(view(row)) : c.notFound()
})

favoriteApi.put('/mail-preferences', async c => {
  const body = await readJson(c)
  const minutes = body?.favoriteEndMinutes
  const enabled = body?.digestEnabled
  const mailOptOut = body?.mailOptOut
  if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > 10080 ||
    typeof enabled !== 'boolean' || (mailOptOut !== undefined && typeof mailOptOut !== 'boolean')) throw new InvalidQuery()
  const row = await c.env.DB.prepare(`
    UPDATE users SET favorite_end_minutes = ?1, digest_enabled = ?2, mail_opt_out = COALESCE(?4, mail_opt_out),
      digest_start_event = CASE WHEN digest_enabled = 0 AND ?2 = 1
        THEN (SELECT event FROM alert_state WHERE id = 1) ELSE digest_start_event END
    WHERE id = ?3 RETURNING ${preferences}
  `).bind(minutes, Number(enabled), c.get('account')!.id, mailOptOut === undefined ? null : Number(mailOptOut)).first<Row>()
  return row ? c.json(view(row)) : c.notFound()
})
