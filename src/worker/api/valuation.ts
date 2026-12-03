import { Hono } from 'hono'
import { defaultDealPreferences, type DealPreferences } from '../../shared/valuation'
import { readJson, type App } from './auth'

export const valuationApi = new Hono<App>()
const prefsColumns = 'enabled, max_bid_percent AS threshold, ends_within_minutes AS windowMinutes, saved_search_id AS searchId, category_id AS categoryId'
type PrefsRow = Omit<DealPreferences, 'enabled'> & { enabled: number }
const view = (row: PrefsRow): DealPreferences => ({ ...row, enabled: Boolean(row.enabled) })
const itemId = (id: string) => /^\d{1,15}$/.test(id) ? Number(id) : 0

valuationApi.get('/deal-alerts', async c => {
  const row = await c.env.DB.prepare(`SELECT ${prefsColumns} FROM alert_prefs WHERE user_id = ?`)
    .bind(c.get('account')!.id).first<PrefsRow>()
  return c.json(row ? view(row) : defaultDealPreferences)
})

valuationApi.put('/deal-alerts', async c => {
  const body = await readJson(c)
  const { enabled, threshold, windowMinutes, searchId, categoryId } = body ?? {}
  if (typeof enabled !== 'boolean' || typeof threshold !== 'number' || !Number.isInteger(threshold) ||
    threshold < 1 || threshold > 100 || typeof windowMinutes !== 'number' || !Number.isSafeInteger(windowMinutes) ||
    windowMinutes < 1 ||
    (searchId !== null && (typeof searchId !== 'number' || !Number.isSafeInteger(searchId) || searchId < 1)) ||
    (categoryId !== null && (typeof categoryId !== 'string' || categoryId.length > 80 || !categoryId)) ||
    (searchId !== null && categoryId !== null)) return c.json({ error: 'invalid_deal_preferences' }, 400)
  const row = await c.env.DB.prepare(`
    INSERT INTO alert_prefs(user_id, enabled, max_bid_percent, ends_within_minutes, saved_search_id, category_id)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6
    WHERE (?5 IS NULL OR EXISTS (SELECT 1 FROM saved_searches WHERE id = ?5 AND user_id = ?1))
      AND (?6 IS NULL OR EXISTS (SELECT 1 FROM categories WHERE id = ?6))
    ON CONFLICT(user_id) DO UPDATE SET enabled = excluded.enabled, max_bid_percent = excluded.max_bid_percent,
      ends_within_minutes = excluded.ends_within_minutes, saved_search_id = excluded.saved_search_id,
      category_id = excluded.category_id, scanned_at = 0
    RETURNING ${prefsColumns}
  `).bind(c.get('account')!.id, Number(enabled), threshold, windowMinutes, searchId, categoryId).first<PrefsRow>()
  return row ? c.json(view(row)) : c.json({ error: 'invalid_deal_preferences' }, 400)
})

valuationApi.put('/items/:id/manual-value', async c => {
  const { value } = (await readJson(c)) ?? {}
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    return c.json({ error: 'invalid_manual_value' }, 400)
  }
  const row = await c.env.DB.prepare(`
    INSERT INTO manual_values(user_id, item_id, value, updated_at)
    SELECT ?, id, ?, ? FROM items WHERE id = ?
    ON CONFLICT(user_id, item_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at RETURNING value
  `).bind(c.get('account')!.id, value, Date.now(), itemId(c.req.param('id'))).first()
  return row ? c.json(row) : c.notFound()
})

valuationApi.delete('/items/:id/manual-value', async c => {
  await c.env.DB.prepare('DELETE FROM manual_values WHERE user_id = ? AND item_id = ?')
    .bind(c.get('account')!.id, itemId(c.req.param('id'))).run()
  return c.body(null, 204)
})
