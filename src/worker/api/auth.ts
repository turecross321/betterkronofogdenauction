import { Hono, type Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { stockholmDay } from '../../shared/stockholm'
import { configuredMailer, consoleMode, invited, isLocal, isLoopback, publicOrigin, type Account, type Env } from '../environment'
import { emailAddress, type Mailer } from '../mail/smtp'

export type App = { Bindings: Env; Variables: { account: Account | null } }
const cookie = 'auction_session'
const day = 86_400_000
const sessionLifetime = 30 * day
const linkLifetime = 15 * 60_000
const rateWindow = linkLifetime
const tokenFormat = /^[0-9a-f]{64}$/
const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
const token = () => hex(crypto.getRandomValues(new Uint8Array(32)))
const hash = async (value: string) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))))

export function validOrigin(env: Env, request: Request) {
  const url = new URL(request.url)
  const origin = isLocal(env) ? url.origin : publicOrigin(env)
  return origin !== null && request.headers.get('Origin') === origin
}

export async function session(c: Context<App>): Promise<Account | null> {
  const value = getCookie(c, cookie)
  if (!value || !tokenFormat.test(value)) return null
  const user = await c.env.DB.prepare(`
    SELECT users.id, email, language FROM sessions JOIN users ON user_id = users.id
    WHERE token_hash = ? AND expires_at > ?
  `).bind(await hash(value), Date.now()).first<Account>()
  return user && invited(c.env, user.email) ? user : null
}

export async function readJson(c: Context<App>) {
  if (c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return null
  try {
    const value: unknown = await c.req.json()
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
  } catch {
    return null
  }
}

async function takeLimit(db: D1Database, key: string, window: number, limit: number) {
  const used = await db.prepare(`
    INSERT INTO login_limits VALUES (?1, ?2, 1)
    ON CONFLICT(key) DO UPDATE SET window = ?2, count = CASE WHEN window = ?2 THEN count + 1 ELSE 1 END
    WHERE window < ?2 OR (window = ?2 AND count < ?3)
    RETURNING count
  `).bind(key, window, limit).first()
  return used !== null
}

async function requestLink(db: D1Database, origin: string, mailer: Mailer, email: string, language: Account['language'], now: number) {
  if (!(await takeLimit(db, 'mail', Math.floor(now / day) * day, 40))) return null
  const value = token()
  const digest = await hash(value)
  await db.batch([
    db.prepare(`INSERT INTO users (email, language, created_at) VALUES (?, ?, ?) ON CONFLICT(email) DO NOTHING`)
      .bind(email, language, now),
    db.prepare(`INSERT INTO login_tokens (token_hash, user_id, expires_at, language)
      SELECT ?, id, ?, ? FROM users WHERE email = ?`).bind(digest, now + linkLifetime, language, email),
    db.prepare(`DELETE FROM login_tokens WHERE token_hash IN (SELECT token_hash FROM login_tokens WHERE expires_at <= ? LIMIT 50)`).bind(now),
    db.prepare(`DELETE FROM login_limits WHERE key IN (SELECT key FROM login_limits WHERE window < ? LIMIT 50)`)
      .bind(now - day),
  ])
  const url = new URL(origin)
  if (language === 'en') url.searchParams.set('lang', language)
  url.hash = `login=${value}`
  const link = url.href
  await mailer.send(language === 'sv' ? {
    to: email, subject: 'Logga in på Auktionsöversikten',
    body: `Öppna länken och bekräfta inloggningen inom 15 minuter.\n\n${link}`,
  } : {
    to: email, subject: 'Sign in to Auction Overview',
    body: `Open the link and confirm your sign-in within 15 minutes.\n\n${link}`,
  })
  return link
}

export const authApi = new Hono<App>()
authApi.get('/session', async c => {
  const account = await session(c)
  return c.json({ browseOpen: isLocal(c.env), account: account && { email: account.email, language: account.language } })
})

authApi.post('/request', async c => {
  const env = c.env
  const url = new URL(c.req.url)
  const localLink = consoleMode(env) && isLoopback(url)
  const origin = publicOrigin(env, url)
  const mailer = configuredMailer(env)
  if (consoleMode(env) && !localLink) return c.json({ ok: true }, 202)
  if (!origin || !mailer) return c.json({ error: 'mail_unavailable' }, 503)
  const body = await readJson(c)
  const email = emailAddress(body?.email)
  const language = body?.language === 'en' ? 'en' : 'sv'
  const now = Date.now()
  const window = Math.floor(now / rateWindow) * rateWindow
  if (!(await takeLimit(env.DB, 'all', window, 20)) || !email ||
    !(await takeLimit(env.DB, await hash(email), window, 3)) || !invited(env, email)) {
    return c.json({ ok: true }, 202)
  }
  const link = requestLink(env.DB, origin, mailer, email, language, now).catch(() => {
    console.error('Login email could not be sent')
    return null
  })
  if (localLink) {
    const loginLink = await link
    return loginLink ? c.json({ ok: true, loginLink }, 202) : c.json({ ok: true }, 202)
  }
  c.executionCtx.waitUntil(link)
  return c.json({ ok: true }, 202)
})

authApi.post('/confirm', async c => {
  const value = (await readJson(c))?.token
  if (typeof value !== 'string' || !tokenFormat.test(value)) return c.json({ error: 'invalid_link' }, 400)
  const db = c.env.DB
  const digest = await hash(value)
  const now = Date.now()
  const user = await db.prepare(`
    SELECT users.id, email, login_tokens.language FROM login_tokens JOIN users ON user_id = users.id
    WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?
  `).bind(digest, now).first<Account>()
  if (!user || !invited(c.env, user.email)) return c.json({ error: 'invalid_link' }, 400)
  const secret = token()
  const sessionHash = await hash(secret)
  const [created] = await db.batch([
    db.prepare(`INSERT INTO sessions (token_hash, user_id, expires_at)
      SELECT ?1, user_id, ?2 FROM login_tokens WHERE token_hash = ?3 AND expires_at > ?4 AND used_at IS NULL
      RETURNING user_id`).bind(sessionHash, now + sessionLifetime, digest, now),
    db.prepare(`UPDATE users SET language = ? WHERE id = (SELECT user_id FROM sessions WHERE token_hash = ?)`)
      .bind(user.language, sessionHash),
    db.prepare(`DELETE FROM login_tokens WHERE token_hash = ? AND EXISTS (SELECT 1 FROM sessions WHERE token_hash = ?)`)
      .bind(digest, sessionHash),
    db.prepare(`DELETE FROM sessions WHERE token_hash IN (SELECT token_hash FROM sessions WHERE expires_at <= ? LIMIT 50)`).bind(now),
  ])
  if (!created.results.length) return c.json({ error: 'invalid_link' }, 400)
  setCookie(c, cookie, secret, {
    httpOnly: true, secure: new URL(c.req.url).protocol === 'https:', sameSite: 'Lax', path: '/', maxAge: sessionLifetime / 1000,
  })
  return c.json({ ok: true })
})

authApi.post('/logout', async c => {
  const value = getCookie(c, cookie)
  if (value && tokenFormat.test(value)) {
    await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await hash(value)).run()
  }
  deleteCookie(c, cookie, { path: '/', httpOnly: true, sameSite: 'Lax', secure: new URL(c.req.url).protocol === 'https:' })
  return c.json({ ok: true })
})

export async function takeMailBudget(db: D1Database, user: number, now: number, urgent: boolean | 'favorite' | 'digest' = false) {
  const used = await db.prepare(`
    INSERT INTO mail_budgets VALUES (?1, ?2, 1)
    ON CONFLICT(user_id) DO UPDATE SET day = ?2, count = CASE WHEN day = ?2 THEN count + 1 ELSE 1 END
    WHERE day < ?2 OR (day = ?2 AND count < 8
      - CASE WHEN ?3 IN (0, 3) AND EXISTS (SELECT 1 FROM alert_prefs WHERE user_id = ?1 AND enabled = 1) THEN 2 ELSE 0 END
      - CASE WHEN ?3 != 2 AND EXISTS (SELECT 1 FROM favorites f JOIN items i ON i.id = f.item_id
        WHERE f.user_id = ?1 AND f.removed = 0 AND i.status = 'active') THEN 2 ELSE 0 END
      - CASE WHEN ?3 = 0 AND EXISTS (SELECT 1 FROM users WHERE id = ?1 AND digest_enabled = 1
        AND (digest_day < ?4 OR digest_due_at < 9007199254740991)) THEN 1 ELSE 0 END)
    RETURNING count
  `).bind(user, Math.floor(now / day), urgent === 'digest' ? 3 : urgent === 'favorite' ? 2 : Number(urgent), stockholmDay(now)).first()
  return used !== null
}

export const nextMailDay = (now: number) => (Math.floor(now / day) + 1) * day
