import { Hono } from 'hono'
import { statuses, sorts, warningTags } from '../../shared/feed'
import { searchFromParams, searchParams, type SavedSearch, type SearchForm } from '../../shared/savedSearch'
import { configuredMailer } from '../environment'
import { readJson, type App } from './auth'
import { takeMailBudget } from '../mail/budget'
import { sendAccountMail } from '../mail/accountMail'
import { publicOrigin } from '../environment'
import { choice, filters, InvalidQuery } from './filters'

export function decodeSearch(query: string, name: string): SearchForm {
  const saved = JSON.parse(query) as Partial<Omit<SearchForm, 'exclude'>> & { all?: string[]; exclude?: string | string[] }
  return {
    ...searchFromParams(new URLSearchParams()), ...saved, name, q: saved.q ?? saved.all?.join(' ') ?? '',
    exclude: Array.isArray(saved.exclude) ? saved.exclude.join(' ') : saved.exclude ?? '',
  }
}

function form(body: Record<string, unknown> | null): SearchForm {
  const field = (key: string, max: number) => {
    const value = body?.[key]
    if (typeof value !== 'string' || value.length > max) throw new InvalidQuery()
    return value.trim()
  }
  const maxPrice = body?.maxPrice
  // Searches saved before the defect filter was retired still carry it.
  const warning = Array.isArray(body?.warning) ? body.warning.filter(tag => tag !== 'defects') : body?.warning
  const shipping = body?.shipping
  if ((maxPrice !== null && (typeof maxPrice !== 'number' || !Number.isSafeInteger(maxPrice) || maxPrice < 0))
    || !Array.isArray(warning) || warning.length > warningTags.length || warning.some(tag => !warningTags.includes(tag))
    || typeof shipping !== 'boolean') throw new InvalidQuery()
  const search = {
    name: field('name', 80), q: field('q', 200), exclude: field('exclude', 200),
    category: field('category', 80), county: field('county', 80), maxPrice, shipping,
    warning: [...new Set(warning)],
    status: choice(statuses, field('status', 10), 'active'),
    sort: body?.sort === null ? null : choice(sorts, field('sort', 20), 'ending'),
    delivery: choice(['instant', 'digest'] as const, body?.delivery === undefined ? null : field('delivery', 10), 'instant'),
  }
  if (!search.name) throw new InvalidQuery()
  filters(searchParams(search), 'active')
  return search
}

interface SearchRow { id: number; name: string; query: string; paused: number; delivery: SearchForm['delivery'] }
const columns = 'id, name, query, paused, delivery'
const searchView = (row: SearchRow): SavedSearch => ({
  ...decodeSearch(row.query, row.name), id: row.id, paused: Boolean(row.paused), delivery: row.delivery,
})
const encode = ({ name: _name, delivery: _delivery, ...search }: SearchForm) => JSON.stringify(search)
const searchId = (id: string) => /^\d{1,15}$/.test(id) ? Number(id) : 0

export const searchesApi = new Hono<App>()
searchesApi.onError((error, c) => {
  if (error instanceof InvalidQuery) return c.json({ error: 'invalid_search' }, 400)
  console.error('Account request failed')
  return c.json({ error: 'account_error' }, 500)
})

searchesApi.get('/searches', async c => {
  const { results } = await c.env.DB.prepare(`SELECT ${columns} FROM saved_searches WHERE user_id = ? ORDER BY id`)
    .bind(c.get('account')!.id).all<SearchRow>()
  return c.json(results.map(searchView))
})

searchesApi.post('/searches', async c => {
  const search = form(await readJson(c))
  const db = c.env.DB
  const user = c.get('account')!.id
  const [reservation, created] = await db.batch<SearchRow>([
    db.prepare(`UPDATE saved_search_ids SET last_id = last_id + 1 WHERE id = 1
      AND (SELECT COUNT(*) FROM saved_searches WHERE user_id = ?) < 12 RETURNING last_id`).bind(user),
    db.prepare(`INSERT INTO saved_searches (id, user_id, name, query, delivery, created_at, start_event, scan_event)
      SELECT last_id, ?1, ?2, ?3, ?5, ?4, event, event FROM saved_search_ids CROSS JOIN alert_state
      WHERE NOT EXISTS (SELECT 1 FROM saved_searches WHERE id = last_id)
        AND (SELECT COUNT(*) FROM saved_searches WHERE user_id = ?1) < 12
      RETURNING ${columns}`).bind(user, search.name, encode(search), Date.now(), search.delivery),
  ])
  if (!reservation.results.length || !created.results[0]) return c.json({ error: 'search_limit' }, 409)
  return c.json(searchView(created.results[0]), 201)
})

searchesApi.put('/searches/:id', async c => {
  const search = form(await readJson(c))
  const db = c.env.DB
  const user = c.get('account')!.id
  const id = searchId(c.req.param('id'))
  const query = encode(search)
  const [, updated] = await db.batch<SearchRow>([
    db.prepare(`DELETE FROM alert_outbox WHERE search_id IN
      (SELECT id FROM saved_searches WHERE id = ? AND user_id = ? AND (query != ? OR delivery != ?))`)
      .bind(id, user, query, search.delivery),
    db.prepare(`UPDATE saved_searches SET name = ?1, query = ?2, delivery = ?5,
      revision = revision + (query != ?2 OR delivery != ?5),
      scan_event = CASE WHEN query != ?2 OR delivery != ?5 THEN start_event ELSE scan_event END
      WHERE id = ?3 AND user_id = ?4 RETURNING ${columns}`).bind(search.name, query, id, user, search.delivery),
  ])
  return updated.results[0] ? c.json(searchView(updated.results[0])) : c.notFound()
})

searchesApi.patch('/searches/:id', async c => {
  const paused = (await readJson(c))?.paused
  if (typeof paused !== 'boolean') throw new InvalidQuery()
  const updated = await c.env.DB.prepare(`UPDATE saved_searches SET paused = ?1, revision = revision + (paused != ?1)
    WHERE id = ?2 AND user_id = ?3 RETURNING ${columns}`)
    .bind(Number(paused), searchId(c.req.param('id')), c.get('account')!.id).first<SearchRow>()
  return updated ? c.json(searchView(updated)) : c.notFound()
})

searchesApi.delete('/searches/:id', async c => {
  const deleted = await c.env.DB.prepare('DELETE FROM saved_searches WHERE id = ? AND user_id = ? RETURNING id')
    .bind(searchId(c.req.param('id')), c.get('account')!.id).first()
  return deleted ? c.body(null, 204) : c.notFound()
})

searchesApi.patch('/language', async c => {
  const language = (await readJson(c))?.language
  if (language !== 'sv' && language !== 'en') throw new InvalidQuery()
  await c.env.DB.prepare('UPDATE users SET language = ? WHERE id = ?').bind(language, c.get('account')!.id).run()
  return c.json({ ok: true })
})

searchesApi.post('/test-mail', async c => {
  const account = c.get('account')!
  const mailer = configuredMailer(c.env)
  const origin = publicOrigin(c.env, new URL(c.req.url))
  if (!mailer || !origin) return c.json({ error: 'mail_unavailable' }, 503)
  if (!(await takeMailBudget(c.env.DB, account.id, Date.now()))) return c.json({ error: 'mail_limit' }, 429)
  try {
    await sendAccountMail(c.env.DB, account.id, origin, mailer, account.language === 'sv' ? {
      to: account.email, subject: 'Testmejl från Auktionsöversikten', body: 'Mejl från dina sparade sökningar kommer till den här adressen.',
    } : {
      to: account.email, subject: 'Auction Overview test email', body: 'Alerts for your saved searches will arrive at this address.',
    }, account.language)
    return c.json({ ok: true })
  } catch {
    return c.json({ error: 'mail_failed' }, 502)
  }
})
