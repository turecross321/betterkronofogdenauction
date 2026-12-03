import { Hono, type Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { configuredMailer, consoleMode, invited, isLocal, isLoopback, publicOrigin, type Account, type Env } from '../environment'
import { hex, secretFormat, secretToken } from '../mail/accountMail'
import { day, reserveLogin } from '../mail/budget'
import { emailAddress } from '../mail/smtp'

export type App = { Bindings: Env; Variables: { account: Account | null } }
const cookie = 'auction_session'
const sessionLifetime = 30 * day
const resendCooldown = 60_000
const linkLifetime = 15 * 60_000
const encoder = new TextEncoder()
const hash = async (value: string) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))))

function accountCap(env: Env) {
  const count = Number(env.MAX_ACCOUNTS)
  return Number.isInteger(count) && count >= 1 && count <= 1000 ? count : 100
}

async function addressKey(email: string) {
  const [name, domain] = email.split('@')
  const recipient = domain === 'gmail.com' || domain === 'googlemail.com'
    ? name.split('+', 1)[0].replaceAll('.', '') + '@gmail.com' : email
  return 'address:' + await hash(recipient)
}

export function validOrigin(env: Env, request: Request) {
  const url = new URL(request.url)
  const origin = isLocal(env) ? url.origin : publicOrigin(env)
  return origin !== null && request.headers.get('Origin') === origin && url.origin === origin
}

export async function session(c: Context<App>): Promise<Account | null> {
  const value = getCookie(c, cookie)
  if (!value || !secretFormat.test(value)) return null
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

async function verifyChallenge(secret: string, value: unknown, hostname: string, ip: string | null) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 2048) return false
  try {
    const body = new URLSearchParams({ secret, response: value })
    if (ip) body.set('remoteip', ip)
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', body, redirect: 'manual', signal: AbortSignal.timeout(3500),
    })
    if (!response.ok) {
      await response.body?.cancel()
      return false
    }
    const result = await response.json<{ success: boolean; hostname: string; action?: string }>()
    return result.success === true && result.hostname === hostname && result.action === 'login'
  } catch {
    return false
  }
}

async function hashIp(ip: string, secret: string, windowEnd: number) {
  const mac = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return 'ip:' + hex(new Uint8Array(await crypto.subtle.sign('HMAC', mac, encoder.encode(windowEnd + ':' + ip))))
}

export async function expireAccounts(db: D1Database, now: number) {
  await db.batch([
    db.prepare('DELETE FROM login_tokens WHERE token_hash IN (SELECT token_hash FROM login_tokens WHERE expires_at <= ? LIMIT 50)').bind(now),
    db.prepare('DELETE FROM login_limits WHERE key IN (SELECT key FROM login_limits WHERE expires_at <= ? LIMIT 50)').bind(now),
    db.prepare('DELETE FROM sessions WHERE token_hash IN (SELECT token_hash FROM sessions WHERE expires_at <= ? LIMIT 50)').bind(now),
    db.prepare('DELETE FROM mail_daily WHERE day < ?').bind(Math.floor(now / day) - 1),
  ])
}

function clearSession(c: Context<App>) {
  deleteCookie(c, cookie, { path: '/', httpOnly: true, sameSite: 'Lax', secure: new URL(c.req.url).protocol === 'https:' })
}

export const authApi = new Hono<App>()
authApi.onError((_error, c) => {
  console.error('Authentication request failed')
  return c.json({ error: 'account_error' }, 500)
})
authApi.get('/session', async c => {
  const account = await session(c)
  return c.json({ browseOpen: true, account: account && { email: account.email, language: account.language },
    turnstileSiteKey: c.env.TURNSTILE_SITE_KEY?.trim() || null })
})

authApi.get('/contact', c => c.json({ email: emailAddress(c.env.CONTACT_EMAIL) ?? emailAddress(c.env.GMAIL_USER) }))

authApi.post('/request', async c => {
  const env = c.env
  const local = isLocal(env)
  const url = new URL(c.req.url)
  const localLink = consoleMode(env) && isLoopback(url)
  if (local && !isLoopback(url)) return c.json({ ok: true }, 202)
  const origin = publicOrigin(env, url)
  const secret = env.TURNSTILE_SECRET_KEY?.trim()
  const siteKey = env.TURNSTILE_SITE_KEY?.trim()
  const ip = local ? null : c.req.header('CF-Connecting-IP') ?? null
  const mailer = configuredMailer(env)
  if (!origin || !mailer || (Boolean(siteKey) !== Boolean(secret)) || (!local && (!siteKey || !secret || !ip))) {
    return c.json({ error: 'mail_unavailable' }, 503)
  }
  const body = await readJson(c)
  const email = emailAddress(body?.email)
  if (!email || !invited(env, email)) return c.json({ ok: true }, 202)
  if (secret && !await verifyChallenge(secret, body?.turnstileToken, new URL(origin).hostname, ip)) {
    return c.json({ error: 'challenge_failed' }, 400)
  }
  const now = Date.now()
  const windowEnd = (Math.floor(now / day) + 1) * day
  const language = body?.language === 'en' ? 'en' : 'sv'
  const value = secretToken()
  const [digest, key, ipKey] = await Promise.all([
    hash(value), addressKey(email), ip && secret ? hashIp(ip, secret, windowEnd) : null,
  ])
  const [reservation] = await env.DB.batch([
    reserveLogin(env.DB, email, key, now, accountCap(env), ipKey),
    env.DB.prepare(`
      INSERT INTO login_tokens (token_hash, email, expires_at, language)
      SELECT ?, ?, ?, ? WHERE changes() = 1
    `).bind(digest, email, now + linkLifetime, language),
    env.DB.prepare(`
      INSERT INTO login_limits SELECT ?1, ?2, 1 WHERE changes() = 1
      ON CONFLICT(key) DO UPDATE SET expires_at = ?2
    `).bind(key, now + resendCooldown),
    env.DB.prepare(`
      INSERT INTO login_limits SELECT ?1, ?2, 1 WHERE ?1 IS NOT NULL AND changes() = 1
      ON CONFLICT(key) DO UPDATE SET count = count + 1
    `).bind(ipKey, windowEnd),
  ])
  if (!reservation.results.length) return c.json({ ok: true }, 202)
  const link = new URL(origin)
  if (language === 'en') link.searchParams.set('lang', language)
  link.hash = 'login=' + value
  const sending = mailer.send(language === 'sv' ? {
    to: email, subject: 'Logga in på Auktionsöversikten',
    body: 'Auktionsöversikten är inofficiell och har ingen koppling till Kronofogden.\n\nÖppna länken och bekräfta inloggningen inom 15 minuter.\n\n' + link.href,
  } : {
    to: email, subject: 'Sign in to Auction Overview',
    body: 'Auction Overview is unofficial and is not affiliated with Kronofogden.\n\nOpen the link and confirm your sign-in within 15 minutes.\n\n' + link.href,
  }).then(() => link.href, () => {
    console.error('Login email could not be sent')
    return null
  })
  // Wait for the mail server, so the page never claims success when sending failed.
  const delivered = await sending
  if (!delivered) return c.json({ error: 'mail_unavailable' }, 503)
  return c.json(localLink ? { ok: true, loginLink: delivered } : { ok: true }, 202)
})

authApi.post('/confirm', async c => {
  const value = (await readJson(c))?.token
  if (typeof value !== 'string' || !secretFormat.test(value)) return c.json({ error: 'invalid_link' }, 400)
  const db = c.env.DB
  const digest = await hash(value)
  const now = Date.now()
  const pending = await db.prepare('SELECT email, language FROM login_tokens WHERE token_hash = ? AND expires_at > ?')
    .bind(digest, now).first<Pick<Account, 'email' | 'language'>>()
  if (!pending || !invited(c.env, pending.email)) return c.json({ error: 'invalid_link' }, 400)
  const secret = secretToken()
  const sessionHash = await hash(secret)
  const [, signedIn] = await db.batch([
    db.prepare(`
      INSERT INTO users (email, language, created_at)
      SELECT email, language, ?2 FROM login_tokens WHERE token_hash = ?1 AND expires_at > ?2
        AND ((SELECT COUNT(*) FROM users) < ?3 OR EXISTS (SELECT 1 FROM users WHERE email = ?4))
      ON CONFLICT(email) DO UPDATE SET language = excluded.language
      RETURNING id
    `).bind(digest, now, accountCap(c.env), pending.email),
    db.prepare(`
      INSERT INTO sessions (token_hash, user_id, expires_at)
      SELECT ?1, id, ?2 FROM users WHERE email = ?3 AND changes() = 1 RETURNING user_id
    `).bind(sessionHash, now + sessionLifetime, pending.email),
    db.prepare('DELETE FROM login_tokens WHERE token_hash = ? AND changes() = 1').bind(digest),
  ])
  if (!signedIn.results.length) {
    return await db.prepare('SELECT 1 FROM login_tokens WHERE token_hash = ? AND expires_at > ?').bind(digest, now).first()
      ? c.json({ error: 'account_limit' }, 409) : c.json({ error: 'invalid_link' }, 400)
  }
  setCookie(c, cookie, secret, {
    httpOnly: true, secure: new URL(c.req.url).protocol === 'https:', sameSite: 'Lax', path: '/', maxAge: sessionLifetime / 1000,
  })
  return c.json({ ok: true })
})

authApi.post('/logout', async c => {
  const value = getCookie(c, cookie)
  if (value && secretFormat.test(value)) {
    await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await hash(value)).run()
  }
  clearSession(c)
  return c.json({ ok: true })
})

authApi.post('/unsubscribe', async c => {
  const key = (await readJson(c))?.token
  if (typeof key !== 'string' || !secretFormat.test(key)) return c.json({ error: 'invalid_link' }, 400)
  const row = await c.env.DB.prepare('UPDATE users SET mail_opt_out = 1 WHERE unsubscribe_key = ? RETURNING id').bind(key).first()
  return row ? c.json({ ok: true }) : c.json({ error: 'invalid_link' }, 400)
})

export const accountPrivacyApi = new Hono<App>()
accountPrivacyApi.delete('/profile', async c => {
  const { email, id } = c.get('account')!
  const db = c.env.DB
  await db.batch([
    db.prepare('DELETE FROM login_tokens WHERE email = ?').bind(email),
    db.prepare('DELETE FROM login_limits WHERE key = ?').bind(await addressKey(email)),
    db.prepare('DELETE FROM users WHERE id = ? AND email = ?').bind(id, email),
  ])
  clearSession(c)
  return c.body(null, 204)
})
