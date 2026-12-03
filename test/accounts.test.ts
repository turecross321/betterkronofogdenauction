import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { searchFromParams } from '../src/shared/savedSearch'
import worker from '../src/worker'
import type { Env } from '../src/worker/environment'
import { runAlerts } from '../src/worker/jobs/alerts'
import { day, reserveLogin, takeMailBudget } from '../src/worker/mail/budget'
import type { Mail } from '../src/worker/mail/smtp'
import { bindDatabase } from './database'
import { decodedBody, fakeSmtp, smtpReplies } from './fakeSmtp'

const { connect } = vi.hoisted(() => ({ connect: vi.fn() }))
vi.mock('cloudflare:sockets', () => ({ connect }))
const migrations = readdirSync(new URL('../migrations/', import.meta.url)).filter(file => file.endsWith('.sql'))
  .map(file => readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'))
const home = 'http://127.0.0.1:8790'
const email = 'reader@example.test'
let sqlite: DatabaseSync
let env: Env
let tasks: Promise<unknown>[]

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const sql of migrations) sqlite.exec(sql)
  env = { DB: bindDatabase(sqlite), LOCAL_SYNC: '1', LOCAL_PORT: '8790' }
  tasks = []
  connect.mockReset()
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  await Promise.all(tasks)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  sqlite.close()
})

function request(path: string, method = 'GET', body?: unknown, cookie?: string, origin = home, base = home, ip = '192.0.2.1') {
  return worker.fetch(new Request(new URL(path, base), { method, headers: {
    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    ...(cookie ? { Cookie: cookie } : {}), ...(origin ? { Origin: origin } : {}),
    'CF-Connecting-IP': ip,
  }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env, {
    waitUntil: (task: Promise<unknown>) => tasks.push(task),
  } as unknown as ExecutionContext)
}

async function localToken(address = email, language = 'en') {
  const response = await request('/api/auth/request', 'POST', { email: address, language })
  expect(response.status).toBe(202)
  const { loginLink } = await response.json<{ loginLink: string }>()
  expect(loginLink).toBeTruthy()
  return new URLSearchParams(new URL(loginLink).hash.slice(1)).get('login')!
}

async function login(address = email, language = 'en') {
  const response = await request('/api/auth/confirm', 'POST', { token: await localToken(address, language) })
  expect(response.status).toBe(200)
  return response.headers.get('Set-Cookie')!.split(';')[0]
}

async function save(cookie: string, query = 'q=tv', name = 'Test search') {
  const response = await request('/api/account/searches', 'POST', { ...searchFromParams(new URLSearchParams(query)), name }, cookie)
  expect(response.status).toBe(201)
  return response.json<{ id: number }>()
}

it('allows local browsing and requires confirmation, hashes credentials, rotates language and logs out', async () => {
  expect((await request('/api/items')).status).toBe(200)
  expect((await request('/api/account/searches')).status).toBe(401)
  const token = await localToken()
  expect(sqlite.prepare('SELECT token_hash FROM login_tokens').get()?.token_hash).not.toBe(token)
  expect(sqlite.prepare('SELECT count(*) n FROM users').get()?.n).toBe(0)
  expect((await request(`/api/auth/confirm?token=${token}`)).status).toBe(404)
  for (const origin of ['', 'https://other.example.test', 'null']) {
    expect((await request('/api/auth/confirm', 'POST', { token }, undefined, origin)).status).toBe(403)
  }
  const results = await Promise.all([request('/api/auth/confirm', 'POST', { token }), request('/api/auth/confirm', 'POST', { token })])
  expect(results.map(response => response.status).sort()).toEqual([200, 400])
  const setCookie = results.find(response => response.ok)!.headers.get('Set-Cookie')!
  expect(setCookie).toMatch(/HttpOnly/i)
  expect(setCookie).toMatch(/SameSite=Lax/i)
  expect(setCookie).not.toMatch(/; Secure/i)
  const cookie = setCookie.split(';')[0]
  expect(sqlite.prepare('SELECT token_hash FROM sessions').get()?.token_hash).not.toBe(cookie.split('=')[1])
  expect(await (await request('/api/auth/session', 'GET', undefined, cookie)).json())
    .toEqual({ browseOpen: true, account: { email, language: 'en' }, turnstileSiteKey: null })
  expect((await request('/api/account/language', 'PATCH', { language: 'sv' }, cookie)).status).toBe(200)
  expect((await request('/api/auth/logout', 'POST', undefined, cookie)).status).toBe(200)
  expect((await request('/api/account/searches', 'GET', undefined, cookie)).status).toBe(401)
})

it('allows cloud browsing and registration, verifies Turnstile and honours optional invitations', async () => {
  const fake = fakeSmtp(smtpReplies)
  connect.mockReturnValue(fake.socket)
  env = { DB: env.DB, PUBLIC_URL: 'https://auction.example.test', GMAIL_USER: 'send@example.test', GMAIL_APP_PASSWORD: 'fake-app-password' }
  const canonical = env.PUBLIC_URL!
  const wrongHost = 'https://host-header.example.test'
  const body = { email: 'READER@EXAMPLE.TEST', language: 'en', turnstileToken: 'fake-token' }
  for (const path of ['/api/items', '/api/deals', '/api/map', '/api/facets', '/api/status']) {
    const response = await request(path, 'GET', undefined, undefined, canonical, canonical)
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toContain('public')
    expect(response.headers.get('X-Robots-Tag')).toContain('noindex')
  }
  const loginRequest = (value: unknown = body, ip?: string) =>
    request('/api/auth/request', 'POST', value, undefined, canonical, canonical, ip)
  expect((await loginRequest()).status).toBe(503)
  env.TURNSTILE_SITE_KEY = 'fake-site'
  env.TURNSTILE_SECRET_KEY = 'fake-secret'
  const verify = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => {
    expect(init?.redirect).toBe('manual')
    expect(new URLSearchParams(init?.body as URLSearchParams).get('response')).toBe(body.turnstileToken)
    return Response.json({ success: true, hostname: new URL(canonical).hostname, action: 'login' })
  })
  verify.mockResolvedValueOnce(Response.json({ success: false }))
  expect((await loginRequest()).status).toBe(400)
  verify.mockResolvedValueOnce(Response.json({ success: true, hostname: new URL(wrongHost).hostname, action: 'login' }))
  expect((await loginRequest()).status).toBe(400)
  expect((await request('/api/auth/request', 'POST', body, undefined, canonical, wrongHost)).status).toBe(403)
  expect(connect).not.toHaveBeenCalled()
  expect(await (await loginRequest()).json()).toEqual({ ok: true })
  expect(await (await loginRequest(body, '192.0.2.2')).json()).toEqual({ ok: true })
  env.INVITED_EMAILS = ' reader@example.test '
  expect(await (await loginRequest({ ...body, email: 'outsider@example.test' })).json()).toEqual({ ok: true })
  expect(sqlite.prepare('SELECT COUNT(*) n FROM users').get()?.n).toBe(0)
  expect(sqlite.prepare("SELECT count(*) n FROM login_limits WHERE key LIKE 'ip:%' AND length(key) = 67").get()?.n).toBe(1)
  await Promise.all(tasks)
  expect(connect).toHaveBeenCalledOnce()
  const message = decodedBody(fake.writes[5]).trim()
  expect(message).toContain('unofficial')
  const link = new URL(message.split('\r\n').at(-1)!)
  expect(link.origin).toBe(canonical)
  const token = new URLSearchParams(link.hash.slice(1)).get('login')
  const confirmed = await request('/api/auth/confirm', 'POST', { token }, undefined, canonical, canonical)
  expect(confirmed.status).toBe(200)
  const cookie = confirmed.headers.get('Set-Cookie')!
  expect(cookie).toMatch(/; Secure/i)
  const data = await request('/api/items', 'GET', undefined, cookie.split(';')[0], canonical, canonical)
  expect(data.status).toBe(200)
  expect(data.headers.get('Cache-Control')).toBe('no-store')
  env.INVITED_EMAILS = ''
  expect((await request('/api/account/searches', 'GET', undefined, undefined, canonical, canonical)).status).toBe(401)
  env.GMAIL_APP_PASSWORD = undefined
  expect((await loginRequest()).status).toBe(503)
})

it('expires pending links and uses loopback for local links despite PUBLIC_URL', async () => {
  env.PUBLIC_URL = 'https://auction.example.test'
  const remote = 'http://192.0.2.1:8790'
  expect(await (await request('/api/auth/request', 'POST', { email }, undefined, remote, remote)).json()).toEqual({ ok: true })
  const now = vi.spyOn(Date, 'now').mockReturnValue(10 * day + 500)
  const expired = await localToken()
  expect(String(vi.mocked(console.info).mock.calls.at(-1)?.[0])).toContain(home)
  expect(await (await request('/api/auth/request', 'POST', { email: email.toUpperCase() })).json()).toEqual({ ok: true })
  now.mockReturnValue(Date.now() + 15 * 60_000)
  expect((await request('/api/auth/confirm', 'POST', { token: expired })).status).toBe(400)
  env.LOCAL_NO_SCRAPE = '1'
  expect((await request('/cdn-cgi/handler/scheduled', 'POST')).status).toBe(204)
  expect(sqlite.prepare('SELECT count(*) n FROM login_tokens').get()?.n).toBe(0)
  await localToken()
  expect(console.info).toHaveBeenCalledTimes(2)
})

it('keeps new addresses within their login share and preserves the mail tier reservations', async () => {
  const now = Date.now()
  for (let id = 1; id <= 100; id++) sqlite.prepare('INSERT INTO users (id,email,created_at) VALUES (?,?,?)')
    .run(id, 'reader' + id + '@example.test', now)
  for (let n = 0; n < 25; n++) expect(await reserveLogin(env.DB, 'new' + n + '@example.test', 'new:' + n, now, 200).first()).toBeTruthy()
  expect(await reserveLogin(env.DB, 'extra@example.test', 'extra', now, 200).first()).toBeNull()
  for (let n = 1; n <= 15; n++) expect(await reserveLogin(env.DB, 'reader' + n + '@example.test', 'existing:' + n, now, 100).first()).toBeTruthy()
  expect(await reserveLogin(env.DB, 'reader16@example.test', 'existing:16', now, 100).first()).toBeNull()
  for (let id = 1; id <= 12; id++) expect(await takeMailBudget(env.DB, id, now, 'digest')).toBe(true)
  expect(await takeMailBudget(env.DB, 13, now, 'digest')).toBe(false)
  for (let id = 13; id <= 40; id++) expect(await takeMailBudget(env.DB, id, now)).toBe(true)
  expect(await takeMailBudget(env.DB, 41, now)).toBe(false)
  for (let id = 41; id <= 80; id++) expect(await takeMailBudget(env.DB, id, now, true)).toBe(true)
  expect(await takeMailBudget(env.DB, 81, now, 'favorite')).toBe(false)
  expect(await takeMailBudget(env.DB, 81, now + day)).toBe(true)
})

it('keeps the address cooldown and daily IP counters in the admission transaction', async () => {
  const canonical = 'https://auction.example.test'
  env = { DB: env.DB, PUBLIC_URL: canonical, TURNSTILE_SITE_KEY: 'fake-site', TURNSTILE_SECRET_KEY: 'fake-secret',
    GMAIL_USER: 'send@example.test', GMAIL_APP_PASSWORD: 'fake-app-password' }
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({ success: true, hostname: 'auction.example.test', action: 'login' }))
  connect.mockImplementation(() => fakeSmtp(smtpReplies).socket)
  const attempt = (address: string, ip: string) => request('/api/auth/request', 'POST',
    { email: address, turnstileToken: 'fake-token' }, undefined, canonical, canonical, ip)
  for (let n = 0; n < 9; n++) expect((await attempt(`reader${n}@example.test`, '192.0.2.1')).status).toBe(202)
  expect(sqlite.prepare("SELECT count FROM login_limits WHERE key LIKE 'ip:%'").get()?.count).toBe(8)
  expect(sqlite.prepare('SELECT login FROM mail_daily').get()?.login).toBe(8)
  await attempt('reader0@example.test', '192.0.2.2')
  expect(sqlite.prepare('SELECT login FROM mail_daily').get()?.login).toBe(8)
  await attempt('reader9@example.test', '192.0.2.2')
  expect(sqlite.prepare('SELECT login FROM mail_daily').get()?.login).toBe(9)
})

it('keeps manual values out of the edge cache and rate-limits without D1 writes', async () => {
  const cookie = await login()
  item(1, 'Test TV', Date.now() + 60_000)
  expect((await request('/api/account/items/1/manual-value', 'PUT', { value: 1950 }, cookie)).status).toBe(200)
  const entries = new Map<string, Response>()
  vi.stubGlobal('caches', { default: {
    match: async (key: Request) => entries.get(key.url)?.clone(),
    put: async (key: Request, response: Response) => { entries.set(key.url, response) },
  } })
  const canonical = 'https://auction.example.test'
  const limit = vi.fn<RateLimit['limit']>().mockResolvedValue({ success: true })
  env = { DB: env.DB, PUBLIC_URL: canonical, PUBLIC_RATE_LIMIT: { limit } }
  const detail = (session?: string) => request('/api/items/1', 'GET', undefined, session, canonical, canonical)
  expect(await (await detail()).json()).toMatchObject({ manualValue: null })
  const privateResponse = await detail(cookie)
  expect(privateResponse.headers.get('Cache-Control')).toBe('no-store')
  expect(await privateResponse.json()).toMatchObject({ manualValue: 1950 })
  expect(await (await detail()).json()).toMatchObject({ manualValue: null })
  expect(entries.size).toBe(1)
  expect(await (await request('/api/items?q=tv&q=other', 'GET', undefined, undefined, canonical, canonical)).status).toBe(400)
  expect(limit.mock.calls[0][0].key).toMatch(/^[a-f0-9]{64}$/)
  const changes = () => sqlite.prepare('SELECT total_changes() n').get()?.n
  const before = changes()
  limit.mockResolvedValue({ success: false })
  expect((await detail()).status).toBe(429)
  expect(changes()).toBe(before)
})

it('caps confirmed accounts, unsubscribes only on POST and deletes account data', async () => {
  env.MAX_ACCOUNTS = '1'
  const second = await localToken('second@example.test')
  const cookie = await login()
  expect((await request('/api/auth/confirm', 'POST', { token: second })).status).toBe(409)
  expect(sqlite.prepare('SELECT count(*) n FROM users').get()?.n).toBe(1)
  await save(cookie)
  expect((await request('/api/account/test-mail', 'POST', undefined, cookie)).status).toBe(200)
  const mail = String(vi.mocked(console.info).mock.calls.at(-1)?.[0])
  const token = new URLSearchParams(new URL(mail.trim().split('\n').at(-1)!).hash.slice(1)).get('unsubscribe')
  expect(token).toHaveLength(64)
  expect((await request('/api/auth/unsubscribe?token=' + token)).status).toBe(404)
  expect(sqlite.prepare('SELECT mail_opt_out FROM users').get()?.mail_opt_out).toBe(0)
  expect((await request('/api/auth/unsubscribe', 'POST', { token })).status).toBe(200)
  expect((await request('/api/account/test-mail', 'POST', undefined, cookie)).status).toBe(429)
  expect((await request('/api/account/profile', 'DELETE', undefined, cookie)).status).toBe(204)
  for (const table of ['users', 'saved_searches', 'sessions', 'mail_budgets']) {
    expect(sqlite.prepare('SELECT count(*) n FROM ' + table).get()?.n).toBe(0)
  }
  expect((await request('/api/account/searches', 'GET', undefined, cookie)).status).toBe(401)
  expect((await request('/api/auth/unsubscribe', 'POST', { token })).status).toBe(400)
})


it('scopes account changes to the owner and enforces the shared daily mail cap', async () => {
  const owner = await login()
  const other = await login('another@example.test')
  const { id } = await save(owner)
  expect(await (await request('/api/account/searches', 'GET', undefined, other)).json()).toEqual([])
  expect((await request(`/api/account/searches/${id}`, 'PATCH', { paused: true }, other)).status).toBe(404)
  expect((await request(`/api/account/searches/${id}`, 'DELETE', undefined, other)).status).toBe(404)
  expect((await request(`/api/account/searches/${id}`, 'GET', undefined, owner)).status).toBe(404)
  expect((await request(`/api/account/searches/${id}`, 'PATCH', { paused: true }, owner, '')).status).toBe(403)
  expect((await request(`/api/account/searches/${id}`, 'PATCH', { paused: true }, owner)).status).toBe(200)
  for (let i = 0; i < 8; i++) expect((await request('/api/account/test-mail', 'POST', undefined, owner)).status).toBe(200)
  expect((await request('/api/account/test-mail', 'POST', undefined, owner)).status).toBe(429)
  expect((await request(`/api/account/searches/${id}`, 'DELETE', undefined, owner)).status).toBe(204)
  expect((await save(owner)).id).toBeGreaterThan(id)
})

function item(id: number, title: string, ends: number, opts: { status?: string; start?: number; bid?: number; description?: string; location?: number } = {}) {
  sqlite.exec("INSERT OR IGNORE INTO auctions(id) VALUES ('round')")
  sqlite.prepare(`INSERT INTO items (id, auction_id, lot_number, status, first_seen, ends_at, title, bid, start_price, description, location_id)
    VALUES (?, 'round', ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, id, opts.status ?? 'active', 1, ends, title, opts.bid ?? 0, opts.start ?? 300, opts.description ?? null, opts.location ?? null)
}

it('groups new active whole-word matches and recognizes late details without mailing old, archived or ended rows', async () => {
  const now = Date.now()
  const ends = now + 86_400_000
  const cookie = await login(email, 'sv')
  item(1, 'Old TV', ends)
  const first = await save(cookie, 'q=tv&maxPrice=500', 'TV under 500')
  const second = await save(cookie, 'q=PS5&exclude=trasig', 'Spelkonsoler')
  item(2, 'TV-bänk PS5', ends, { start: 850, bid: 450, description: 'Svart' })
  item(3, 'Bredbildstv', ends)
  item(4, 'TV', ends, { bid: 550 })
  item(5, 'Archived TV', ends, { status: 'closed' })
  sqlite.exec("UPDATE items SET status = 'active' WHERE id = 5")
  item(6, 'Expired TV', now - 1)
  item(7, 'Låda', ends)
  item(8, 'PS5', ends, { description: 'trasig' })
  const send = vi.fn<(mail: Mail) => Promise<void>>().mockResolvedValue(undefined)
  await runAlerts(env, now, { send })
  expect(send).toHaveBeenCalledTimes(1)
  expect(send.mock.calls[0][0]).toMatchObject({ to: email, subject: 'Nya träffar på Auktionsöversikten' })
  const body = send.mock.calls[0][0].body
  expect(body.match(/TV-bänk PS5/g)).toHaveLength(1)
  expect(body).toContain(`account=${first.id}`)
  expect(body).toContain(`account=${second.id}`)
  expect(body).toContain(`${home}/?item=2`)
  expect(body).toContain('inA=round&inO=2')
  expect(body).toContain('450')
  expect(body).not.toMatch(/Archived TV|Old TV|Expired TV|Bredbildstv/)
  sqlite.exec("UPDATE items SET description = 'Med TV, HDMI' WHERE id = 7; UPDATE items SET description = 'TV, nyskick' WHERE id IN (1, 2)")
  await runAlerts(env, now + 60_000, { send })
  expect(send).toHaveBeenCalledTimes(2)
  expect(send.mock.calls[1][0].body).toContain('item=7')
  expect(send.mock.calls[1][0].body).not.toMatch(/item=[12](?!\d)/)
  await runAlerts(env, now + 120_000, { send })
  expect(send).toHaveBeenCalledTimes(2)
  expect(sqlite.prepare('SELECT COUNT(*) AS n FROM sent_notifications').get()?.n).toBe(3)
})

it('checkpoints bounded scans, handles county updates and records successful retries only', async () => {
  const now = Date.now()
  const ends = now + 86_400_000
  const cookie = await login()
  await save(cookie, 'q=tv&county=AB')
  sqlite.exec("INSERT INTO counties VALUES ('AB','Stockholm'); INSERT INTO locations(id,address) VALUES (1,'Stockholm')")
  for (let i = 1; i <= 100; i++) item(i, 'Lamp', ends)
  item(101, 'TV', ends, { location: 1 })
  const send = vi.fn<(mail: Mail) => Promise<void>>().mockRejectedValueOnce(new Error('fake disconnect')).mockResolvedValue(undefined)
  await runAlerts(env, now, { send })
  expect(send).not.toHaveBeenCalled()
  expect(sqlite.prepare('SELECT scan_event FROM saved_searches').get()?.scan_event).toBe(100)
  sqlite.exec("UPDATE locations SET county = 'AB' WHERE id = 1")
  await runAlerts(env, now + 60_000, { send })
  expect(send).toHaveBeenCalledTimes(1)
  expect(sqlite.prepare('SELECT COUNT(*) n FROM sent_notifications').get()?.n).toBe(0)
  expect(sqlite.prepare('SELECT attempts, due_at FROM alert_outbox').get()).toMatchObject({ attempts: 1, due_at: now + 120_000 })
  await runAlerts(env, now + 119_999, { send })
  expect(send).toHaveBeenCalledTimes(1)
  await Promise.all([runAlerts(env, now + 120_000, { send }), runAlerts(env, now + 120_000, { send })])
  expect(send).toHaveBeenCalledTimes(2)
  expect(send.mock.calls[1][0].body).toContain('item=101')
  expect(sqlite.prepare('SELECT COUNT(*) n FROM sent_notifications').get()?.n).toBe(1)
})

it('waits through pause, retains sent markers on edit and stops retrying after five failures', async () => {
  const now = Date.now()
  const ends = now + 86_400_000
  const cookie = await login()
  const { id } = await save(cookie)
  const path = `/api/account/searches/${id}`
  expect((await request(path, 'PATCH', { paused: true }, cookie)).status).toBe(200)
  item(1, 'TV', ends)
  item(2, 'PS5', ends)
  const send = vi.fn<(mail: Mail) => Promise<void>>().mockResolvedValue(undefined)
  await runAlerts(env, now, { send })
  expect(send).not.toHaveBeenCalled()
  expect((await request(path, 'PATCH', { paused: false }, cookie)).status).toBe(200)
  await runAlerts(env, now + 1_000, { send })
  expect(send).toHaveBeenCalledTimes(1)
  const edited = { ...searchFromParams(new URLSearchParams('maxPrice=350')), name: 'All under 350' }
  expect((await request(path, 'PUT', edited, cookie)).status).toBe(200)
  send.mockRejectedValue(new Error('fake disconnect'))
  for (const minute of [1, 2, 4, 8, 16, 32]) await runAlerts(env, now + minute * 60_000, { send })
  expect(send).toHaveBeenCalledTimes(6)
  expect(send.mock.calls[1][0].body).toContain('item=2')
  expect(send.mock.calls[1][0].body).not.toContain('item=1')
  expect(sqlite.prepare('SELECT item_id, attempts FROM alert_outbox').get()).toMatchObject({ item_id: 2, attempts: 5 })
  expect(sqlite.prepare('SELECT COUNT(*) n FROM sent_notifications').get()?.n).toBe(1)
})
