import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FeedDetail, FeedPage } from '../src/shared/feed'
import { defaultDealPreferences, feePercentage, suggestedMaxBid } from '../src/shared/valuation'
import worker from '../src/worker'
import { takeMailBudget } from '../src/worker/mail/budget'
import type { Env } from '../src/worker/environment'
import { runDealAlerts } from '../src/worker/jobs/dealAlerts'
import { runValuations } from '../src/worker/jobs/valuate'
import type { Mail } from '../src/worker/mail/smtp'
import { auctionet, auctionetSales, hammerPrice } from '../src/worker/valuation/auctionet'
import { combine } from '../src/worker/valuation/combine'
import { history, lotColumns } from '../src/worker/valuation/history'
import { identity, type Lot } from '../src/worker/valuation/matching'
import { hour } from '../src/worker/valuation/providers'
import { tradera } from '../src/worker/valuation/tradera'
import { utrop } from '../src/worker/valuation/utrop'
import sample from './fixtures/auctionet-ended.json'
import { bindDatabase } from './database'

const migrations = readdirSync(new URL('../migrations/', import.meta.url)).filter(file => file.endsWith('.sql'))
  .map(file => readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'))
const home = 'http://127.0.0.1:8787'
let sqlite: DatabaseSync
let env: Env
let now: number
const clock = () => now

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const sql of migrations) sqlite.exec(sql)
  sqlite.exec(`
    INSERT INTO auctions(id) VALUES ('round'), ('a'), ('b'), ('c');
    INSERT INTO categories(id, name, parent_id) VALUES ('036', 'Telefoner & Tillbehör', NULL),
      ('1395582', 'Telefoner', '036'), ('02', 'Accessoarer & Klockor', NULL), ('1395597', 'Klockor', '02');
    INSERT INTO users(id, email, language, created_at) VALUES (1, 'reader@example.test', 'en', 0), (2, 'other@example.test', 'sv', 0);
  `)
  env = { DB: bindDatabase(sqlite), LOCAL_SYNC: '1' }
  now = Date.now()
})
afterEach(() => { vi.restoreAllMocks(); sqlite.close() })

function item(id: number, title: string, {
  description = '', price = null as number | null, outcome = 'unknown', status = 'active',
  bid = null as number | null, start = 1000, ends = now + hour, round = 'round',
  root = '036', leaf = '1395582',
} = {}) {
  sqlite.prepare(`
    INSERT INTO items(id, auction_id, lot_number, title, description, category_id, leaf_category_id,
      bid, start_price, first_seen, ends_at, status, outcome, final_price)
    VALUES (?,?,?,?,?,?,?,?,?,0,?,?,?,?)
  `).run(id, round, id, title, description, root, leaf, bid, start, ends, status, outcome, price)
}

// A medium-confidence estimate backed by local sales, as the valuation job would store it.
function marketEstimate(id: number, value: number, confidence = 'medium') {
  const sources = JSON.stringify({ history: { value, low: value, high: value, sampleSize: 5, matchNote: 'matchingLocalSales' } })
  sqlite.prepare(`INSERT INTO item_estimates (item_id, value, confidence, base_value, base_confidence, sources)
    VALUES (?, ?, ?, ?, ?, ?)`).run(id, value, confidence, value, confidence, sources)
}

function row(id: number): Lot {
  return sqlite.prepare(`SELECT ${lotColumns} FROM items i WHERE id = ?`).get(id) as unknown as Lot
}

function authenticate(id: number) {
  const token = String(id).repeat(64)
  sqlite.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(createHash('sha256').update(token).digest('hex'), id, now + hour)
  return `auction_session=${token}`
}

function request(path: string, cookie = '', method = 'GET', body?: unknown) {
  return worker.fetch(new Request(home + path, { method, headers: {
    Origin: home, ...(cookie ? { Cookie: cookie } : {}),
    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
  }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env, {} as ExecutionContext)
}

it('matches only comparable, confirmed hammer sales and requires a sample across rounds', async () => {
  item(1, 'iPhone 12 128 GB')
  const sold = { status: 'closed', outcome: 'sold' }
  item(2, 'Mobiltelefon iPhone 12 128 GB', { ...sold, round: 'a', price: 1800 })
  item(3, 'iPhone 12 128 GB', { ...sold, round: 'b', price: 2000 })
  item(4, 'iPhone 12 128 GB', { ...sold, round: 'c', price: 20000 })
  item(5, 'iPhone 14 128 GB', { ...sold, price: 800 })
  item(6, 'iPhone 12 64 GB', { ...sold, price: 800 })
  item(7, 'Skal iPhone 12 128 GB', { ...sold, price: 800 })
  item(8, 'iPhone 12 128 GB', { ...sold, price: 800, description: '3 stycken i samma parti' })
  item(9, 'iPhone 12 128 GB', { ...sold, price: 800, outcome: 'unknown' })
  item(10, 'iPhone 12 128 GB', { ...sold, outcome: 'unsold' })
  sqlite.exec("INSERT INTO results(item_id, auction_id, final_price, closed_at) VALUES (10, 'round', 400, 0)")
  expect(await history(env.DB, row(1))).toMatchObject({ value: 2000, sampleSize: 3 })
  sqlite.exec("UPDATE items SET auction_id = 'a' WHERE id IN (3, 4)")
  expect(await history(env.DB, row(1))).toBeUndefined()
})

it('distinguishes TV sizes, console revisions, bundle titles and vehicles', () => {
  const lot = { id: 1, title: 'TV TCL 98"', description: 'TCL 98" C735 QLED', category_id: '022',
    leaf_category_id: '1395580', regnr: null, warning_tags: '[]' }
  const key = identity(lot, 'history')
  expect(key).toBeTruthy()
  expect(identity({ ...lot, title: 'TV TCL 98 tum' }, 'history')).toBe(key)
  expect(identity({ ...lot, title: 'TV TCL 55"', description: 'TCL 55" C735 QLED' }, 'history')).not.toBe(key)
  expect(identity({ ...lot, title: 'TV TCL 98"' , description: 'TCL 98" C745' }, 'history')).not.toBe(key)
  const console = { ...lot, title: 'PlayStation 5', description: 'Modell CFI-1116A' }
  expect(identity(console, 'history')).toBeTruthy()
  expect(identity({ ...console, title: 'PS5' }, 'history')).toBe(identity(console, 'history'))
  expect(identity({ ...console, description: 'Modell CFI-2116' }, 'history')).not.toBe(identity(console, 'history'))
  expect(identity({ ...console, description: 'Med två handkontroller' }, 'history')).toBeUndefined()
  expect(identity({ ...lot, title: 'Volvo V70 D5', category_id: '030' }, 'history')).toBeUndefined()
})

it('combines market agreement, sample size and condition', () => {
  const history = { value: 1300, low: 1200, high: 1400, sampleSize: 5, matchNote: 'matchingLocalSales' } as const
  const auctionet = { ...history, value: 1200, matchNote: 'matchingAuctionetSales' } as const
  expect(combine({}, false)).toBeUndefined()
  expect(combine({ utrop: utrop(1300) }, false)?.confidence).toBe('low')
  expect(combine({ utrop: utrop(1300), history }, false)?.confidence).toBe('medium')
  expect(combine({ history, auctionet }, true)?.confidence).toBe('medium')
  expect(combine({ history, auctionet, utrop: utrop(1300) }, false)).toMatchObject({ value: 1250, confidence: 'high' })
  expect(combine({ history, auctionet, utrop: utrop(100) }, false)?.confidence).toBe('low')
})

it('uses sold SEK hammer bids, matches titles and persists Auctionet caching, pacing and backoff', async () => {
  expect(sample.items.map(hammerPrice)).toEqual([2000, undefined, undefined, 1200, undefined])
  const lot: Lot = { id: 1, title: 'Klocka Omega 1234', description: '', category_id: '02',
    leaf_category_id: '1395597', regnr: null, warning_tags: '[]' }
  const entry = { title: lot.title, currency: 'SEK', state: 'sold', bids: [{ amount: 300 }, { amount: 200 }] }
  const items = [{ ...entry, id: 1 }, { ...entry, id: 2 }, { ...entry, id: 3 },
    { ...entry, id: 4, title: 'Klocka Omega 1235' }, { ...entry, id: 5, title: '2 st Klocka Omega 1234' }]
  const key = identity(lot, 'auctionet')!
  expect(auctionetSales({ items }, lot, key)).toMatchObject({ value: 300, sampleSize: 3 })
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ items }))
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '600' } }))
  expect(await auctionet(env.DB, lot, fetcher, clock)).toMatchObject({ value: 300 })
  const url = new URL(String(fetcher.mock.calls[0][0]))
  expect(url.searchParams.get('is')).toBe('ended')
  expect(await auctionet(env.DB, lot, fetcher, clock)).toMatchObject({ value: 300 })
  const second = { ...lot, title: 'Klocka Omega 4321' }
  const deferred = vi.fn()
  expect(await auctionet(env.DB, second, fetcher, clock, deferred)).toBeUndefined()
  expect(deferred).toHaveBeenCalledOnce()
  expect(fetcher).toHaveBeenCalledTimes(1)
  now += 60_000
  expect(await auctionet(env.DB, second, fetcher, clock)).toBeUndefined()
  now += 9 * 60_000
  expect(await auctionet(env.DB, second, fetcher, clock)).toBeUndefined()
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it('uses only an unambiguous Tradera leaf, persists quotas and drops estimates at expiry', async () => {
  item(1, 'iPhone 12 128 GB')
  const lookup = vi.fn<typeof fetch>()
  expect(await tradera(env, row(1), lookup, clock)).toBeUndefined()
  expect(lookup).not.toHaveBeenCalled()
  env.TRADERA_APP_ID = 'fake-app'
  env.TRADERA_APP_KEY = 'fake-key'
  lookup.mockResolvedValueOnce(Response.json([{ id: 5, name: 'Mobiltelefoner', childCategories: [
    { id: 340186, name: 'iPhone iOS', childCategories: [] },
  ] }])).mockResolvedValueOnce(Response.json({ low: 1000, high: 1300, suggested: 1200, currency: 'SEK' }))
  await runValuations(env, true, lookup, clock)
  expect(String(lookup.mock.calls[0][0])).toBe('https://api.tradera.com/v4/categories')
  expect(new Headers(lookup.mock.calls[0][1]?.headers).get('X-App-Id')).toBe('fake-app')
  now += hour / 4
  await runValuations(env, true, lookup, clock)
  expect(new URL(String(lookup.mock.calls[1][0])).searchParams.get('categoryId')).toBe('340186')
  const estimate = (await (await request('/api/items/1')).json()) as FeedDetail
  expect(estimate.estimate?.sources.tradera).toMatchObject({ value: 1200, sampleSize: null })
  env.TRADERA_APP_KEY = undefined
  expect((await (await request('/api/items/1')).json() as FeedDetail).estimate?.sources.tradera).toBeUndefined()
  env.TRADERA_APP_KEY = 'fake-key'
  expect(sqlite.prepare('SELECT count(*) n FROM tradera_requests').get()).toEqual({ n: 2 })
  sqlite.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < 448)
    INSERT INTO tradera_requests SELECT ? - i * 1000 FROM n`).run(now - hour)
  now += 60_000
  const deferred = vi.fn()
  expect(await tradera(env, row(1), lookup, clock, deferred)).toBeUndefined()
  expect(deferred).toHaveBeenCalledOnce()
  expect(lookup).toHaveBeenCalledTimes(2)
  now += hour
  await runValuations(env, true, lookup, clock)
  expect(sqlite.prepare('SELECT count(*) n FROM item_estimates').get()).toEqual({ n: 0 })
  expect(sqlite.prepare('SELECT count(*) n FROM valuations').get()).toEqual({ n: 0 })
})

it('queues the earliest lots first, regenerates on detail arrival and clears on close', async () => {
  item(1, 'iPhone 12', { ends: now + hour / 2 })
  item(2, 'iPhone 13', { ends: now + hour / 4 })
  item(3, 'iPhone 14')
  const offline = vi.fn<typeof fetch>()
  await runValuations(env, false, offline, clock)
  expect(sqlite.prepare('SELECT item_id FROM item_estimates ORDER BY item_id').all()).toEqual([{ item_id: 1 }, { item_id: 2 }])
  sqlite.exec("UPDATE items SET description = 'Details received' WHERE id = 1")
  expect(sqlite.prepare('SELECT item_id FROM item_estimates ORDER BY item_id').all()).toEqual([{ item_id: 2 }])
  await runValuations(env, false, offline, clock)
  sqlite.exec("UPDATE items SET status = 'closed' WHERE id = 1")
  expect(sqlite.prepare('SELECT item_id FROM item_estimates ORDER BY item_id').all()).toEqual([{ item_id: 2 }, { item_id: 3 }])
  expect(offline).not.toHaveBeenCalled()
})

it('uses the verified PS5 leaf on Workers without fetching the category tree', async () => {
  const lot = { id: 1, title: 'PlayStation 5', category_id: '011', leaf_category_id: '1395575',
    description: 'CFI-1216A', regnr: null, warning_tags: '[]' }
  const lookup = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({ low: 5750, high: 7902, suggested: 6701, currency: 'SEK' }))
  const cloud = { DB: env.DB, TRADERA_APP_ID: 'fake-app', TRADERA_APP_KEY: 'fake-key' }
  expect(await tradera(cloud, lot, lookup, clock)).toMatchObject({ low: 5750, high: 7902, value: 6701 })
  expect(lookup).toHaveBeenCalledOnce()
  const url = new URL(String(lookup.mock.calls[0][0]))
  expect(url.pathname).toBe('/v4/pricing/suggestion')
  expect(url.searchParams.get('categoryId')).toBe('1000006')
})

it('discards a Tradera response if a lot closes while the lookup is in flight', async () => {
  item(1, 'iPhone 12 128 GB')
  env.TRADERA_APP_ID = 'fake-app'
  env.TRADERA_APP_KEY = 'fake-key'
  sqlite.prepare("UPDATE valuation_providers SET cache = ?, cache_until = ? WHERE provider = 'tradera'")
    .run(JSON.stringify({ iphone: 340186 }), now + hour)
  const lookup = vi.fn<typeof fetch>().mockImplementation(async () => {
    sqlite.exec("UPDATE items SET status = 'closed' WHERE id = 1")
    return Response.json({ low: 1000, high: 1300, suggested: 1200, currency: 'SEK' })
  })
  await runValuations(env, true, lookup, clock)
  expect(lookup).toHaveBeenCalledOnce()
  expect(sqlite.prepare('SELECT item_id FROM item_estimates').all()).toEqual([])
  expect(sqlite.prepare('SELECT item_id FROM valuation_jobs').all()).toEqual([])
})

it('ranks Deals with cursor pagination, hides uncertain estimates by default and ignores start prices alone', async () => {
  item(1, 'iPhone 12', { bid: 200 })
  item(2, 'iPhone 14', { bid: 400 })
  item(3, 'iPhone 15', { bid: 300 })
  const page = async (path: string) => await (await request(path)).json() as FeedPage
  expect((await page('/api/deals')).items).toEqual([])
  expect((await page('/api/deals?low=1')).items).toEqual([])
  marketEstimate(1, 2000)
  marketEstimate(2, 2000)
  marketEstimate(3, 2000, 'low')
  sqlite.exec("INSERT INTO items(id, auction_id, lot_number, title, bid, start_price, first_seen, ends_at, status) VALUES (5, 'round', 5, 'Start only', 100, 1000, 0, " + (now + hour) + ", 'active')")
  sqlite.exec(`INSERT INTO item_estimates (item_id, value, confidence, base_value, base_confidence, sources)
    VALUES (5, 1000, 'medium', 1000, 'medium', '{"utrop":{"value":1000,"low":1000,"high":1000,"sampleSize":null,"matchNote":"auctioneerEstimate"}}')`)
  const deals = await page('/api/deals')
  expect(deals.items.map(lot => lot.id)).toEqual([1, 2])
  expect(deals.items[0].estimate).toEqual({ value: 2000, confidence: 'medium', basis: ['history'] })
  expect((await page('/api/deals?low=1')).items.map(lot => lot.id)).toEqual([1, 3, 2])
  const first = await page('/api/deals?limit=1')
  expect(first.items.map(lot => lot.id)).toEqual([1])
  expect((await page(`/api/deals?cursor=${encodeURIComponent(first.nextCursor!)}`)).items.map(lot => lot.id)).toEqual([2])
  const signedIn = authenticate(1)
  const detail = await (await request('/api/items/1', signedIn)).json() as FeedDetail
  expect(detail.estimate).toMatchObject({ value: 2000, confidence: 'medium' })
  expect(detail).not.toHaveProperty('manualValue')
  expect((await request('/api/account/items/1/manual-value', signedIn, 'PUT', { value: 2000 })).status).toBe(404)
})

it('shares the budget, respects saved search scope and retries one under-value email per user and item', async () => {
  const cookie = authenticate(1)
  const prefsPath = '/api/account/deal-alerts'
  expect(await (await request(prefsPath, cookie)).json()).toEqual(defaultDealPreferences)
  const set = (overrides = {}) => request(prefsPath, cookie, 'PUT', { ...defaultDealPreferences, enabled: true, ...overrides })
  expect((await set({ searchId: 99 })).status).toBe(400)
  sqlite.exec(`INSERT INTO saved_searches(id,user_id,name,query,delivery,created_at)
    VALUES (1,1,'Phones','{"q":"iphone","exclude":"defekt"}','instant',0),
           (2,2,'Private','{"q":"tablet"}','instant',0)`)
  expect((await set({ searchId: 2 })).status).toBe(400)
  expect((await set({ searchId: 1 })).status).toBe(200)
  item(1, 'iPhone 12', { start: 200, bid: 0 })
  item(2, 'iPhone 12', { start: 200, bid: 20, ends: now + hour / 2 })
  item(3, 'iPad Air', { start: 100, ends: now + hour / 2 })
  item(4, 'iPhone 12', { start: 200, ends: now + 3 * hour })
  for (const id of [1, 3, 4]) marketEstimate(id, 1000)
  const mail: Mail[] = []
  const send = vi.fn(async (value: Mail) => { mail.push(value) })
  send.mockRejectedValueOnce(new Error('SMTP failed'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  for (let n = 0; n < 6; n++) expect(await takeMailBudget(env.DB, 1, now)).toBe(true)
  expect(await takeMailBudget(env.DB, 1, now)).toBe(false)
  await runDealAlerts(env, clock, { send })
  await runDealAlerts(env, clock, { send })
  expect(send).toHaveBeenCalledTimes(1)
  now += 60_000
  await runDealAlerts(env, clock, { send })
  await runDealAlerts(env, clock, { send })
  expect(send).toHaveBeenCalledTimes(2)
  sqlite.exec('DELETE FROM mail_budgets')
  await runDealAlerts(env, clock, { send })
  expect(send).toHaveBeenCalledTimes(2)
  expect(mail[0].body).toMatch(/Starting price.*200[\s\S]*Estimated value.*1,000[\s\S]*Local sold lots.*1,000[\s\S]*Fees are not included[\s\S]*item=1[\s\S]*auktion\.kronofogden/)
  expect(sqlite.prepare("SELECT notification_key FROM sent_notifications WHERE user_id = 1").all()).toEqual([{ notification_key: 'deal:1' }])
  sqlite.exec('DELETE FROM saved_searches WHERE id = 1')
  expect(await (await request(prefsPath, cookie)).json()).toMatchObject({ enabled: false, searchId: null })
})

it('rechecks the current bid after selecting a deal and before the mail call', async () => {
  item(1, 'iPhone 12', { start: 200 })
  marketEstimate(1, 1000)
  sqlite.exec('INSERT INTO alert_prefs(user_id,enabled) VALUES (1,1)')
  sqlite.exec(`
    CREATE TRIGGER raise_bid AFTER INSERT ON mail_budgets
    BEGIN UPDATE items SET bid = 600 WHERE id = 1; END
  `)
  const send = vi.fn()
  await runDealAlerts(env, clock, { send })
  expect(send).not.toHaveBeenCalled()
})

it('parses only straightforward fee text and calculates an integer max bid', () => {
  expect(feePercentage('Inga avgifter tillkommer!')).toBe(0)
  expect(feePercentage('Inropsavgift: 12,5 % inkl. moms')).toBe(12.5)
  expect(feePercentage('Inropsavgift 12,5 % + 100 kr')).toBeNull()
  expect(feePercentage(null)).toBeNull()
  expect(suggestedMaxBid(2300, 100, 0, 10)).toBe(2000)
  expect(suggestedMaxBid(180, 90, 100, null)).toBe(0)
})
