import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { searchFromParams } from '../src/shared/savedSearch'
import worker from '../src/worker'
import type { Env } from '../src/worker/environment'
import { runAlerts } from '../src/worker/jobs/alerts'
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
  sqlite.close()
})

function request(path: string, method = 'GET', body?: unknown, cookie?: string, origin = home, base = home) {
  return worker.fetch(new Request(new URL(path, base), { method, headers: {
    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    ...(cookie ? { Cookie: cookie } : {}), ...(origin ? { Origin: origin } : {}),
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
  expect(await (await request('/api/auth/session', 'GET', undefined, cookie)).json()).toEqual({ browseOpen: true, account: { email, language: 'en' } })
  expect((await request('/api/account/language', 'PATCH', { language: 'sv' }, cookie)).status).toBe(200)
  expect((await request('/api/auth/logout', 'POST', undefined, cookie)).status).toBe(200)
  expect((await request('/api/account/searches', 'GET', undefined, cookie)).status).toBe(401)
})

it('denies cloud data by default and sends invite-only links using the configured HTTPS origin', async () => {
  const fake = fakeSmtp(smtpReplies)
  connect.mockReturnValue(fake.socket)
  env = { DB: env.DB, PUBLIC_URL: 'https://auction.example.test', GMAIL_USER: 'send@example.test', GMAIL_APP_PASSWORD: 'fake-app-password' }
  const canonical = env.PUBLIC_URL!
  const wrongHost = 'https://host-header.example.test'
  const body = { email: 'READER@EXAMPLE.TEST', language: 'en' }
  for (const path of ['/api/items', '/api/items/1', '/api/items/1/thumbnail', '/api/facets', '/api/status']) {
    const response = await request(path, 'GET', undefined, undefined, canonical, wrongHost)
    expect(response.status).toBe(401)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
  }
  const emptyInvite = await request('/api/auth/request', 'POST', body, undefined, canonical, wrongHost)
  expect(await emptyInvite.json()).toEqual({ ok: true })
  expect(connect).not.toHaveBeenCalled()
  env.INVITED_EMAILS = ' owner@example.test, READER@example.test '
  const invited = await request('/api/auth/request', 'POST', body, undefined, canonical, wrongHost)
  const outsider = await request('/api/auth/request', 'POST', { email: 'outsider@example.test' }, undefined, canonical, wrongHost)
  expect(invited.status).toBe(outsider.status)
  expect(await invited.text()).toBe(await outsider.text())
  await Promise.all(tasks)
  expect(connect).toHaveBeenCalledExactlyOnceWith({ hostname: 'smtp.gmail.com', port: 465 }, { secureTransport: 'on', allowHalfOpen: false })
  const link = decodedBody(fake.writes[5]).trim().split('\r\n').at(-1)!
  expect(new URL(link).origin).toBe(canonical)
  const token = new URLSearchParams(new URL(link).hash.slice(1)).get('login')
  const confirmed = await request('/api/auth/confirm', 'POST', { token }, undefined, canonical, canonical)
  expect(confirmed.status).toBe(200)
  const cookie = confirmed.headers.get('Set-Cookie')!
  expect(cookie).toMatch(/; Secure/i)
  const data = await request('/api/items', 'GET', undefined, cookie.split(';')[0], canonical, canonical)
  expect(data.status).toBe(200)
  expect(data.headers.get('Cache-Control')).toBe('no-store')
  env.INVITED_EMAILS = ''
  expect((await request('/api/items', 'GET', undefined, cookie.split(';')[0], canonical, canonical)).status).toBe(401)
  env.GMAIL_APP_PASSWORD = undefined
  expect((await request('/api/auth/request', 'POST', body, undefined, canonical, canonical)).status).toBe(503)
})

it('expires links and rate-limits addresses and the overall request stream', async () => {
  const nonLoopback = 'http://192.0.2.1:8790'
  expect(await (await request('/api/auth/request', 'POST', { email }, undefined, nonLoopback, nonLoopback)).json()).toEqual({ ok: true })
  expect(console.info).not.toHaveBeenCalled()
  const expired = await localToken()
  sqlite.exec('UPDATE login_tokens SET expires_at = 0')
  expect((await request('/api/auth/confirm', 'POST', { token: expired })).status).toBe(400)
  await localToken(email.toUpperCase())
  await localToken()
  expect(await (await request('/api/auth/request', 'POST', { email })).json()).toEqual({ ok: true })
  env.INVITED_EMAILS = email
  for (let i = 0; i < 16; i++) {
    expect((await request('/api/auth/request', 'POST', { email: `outsider${i}@example.test` })).status).toBe(202)
  }
  env.INVITED_EMAILS = undefined
  expect(await (await request('/api/auth/request', 'POST', { email: 'another@example.test' })).json()).toEqual({ ok: true })
  expect(console.info).toHaveBeenCalledTimes(3)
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
