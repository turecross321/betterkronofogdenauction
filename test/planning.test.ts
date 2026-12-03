import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { calendarEvent } from '../src/shared/calendar'
import { haversineKm, validPoint } from '../src/shared/query'
import { searchFromParams } from '../src/shared/savedSearch'
import worker from '../src/worker'
import { takeMailBudget } from '../src/worker/mail/budget'
import type { Env } from '../src/worker/environment'
import { runAlerts } from '../src/worker/jobs/alerts'
import { runDigest } from '../src/worker/jobs/digest'
import { runFavoriteAlerts } from '../src/worker/jobs/favoriteAlerts'
import { runGeocoding } from '../src/worker/jobs/geocode'
import type { Mail } from '../src/worker/mail/smtp'
import { parseEventText } from '../src/worker/scraper/objectDetail'
import { bindDatabase } from './database'

const directory = new URL('../migrations/', import.meta.url)
const migrations = readdirSync(directory).filter(name => name.endsWith('.sql')).sort()
  .map(name => readFileSync(new URL(name, directory), 'utf8'))
const home = 'http://127.0.0.1:8787'
const token = 'a'.repeat(64)
const minute = 60_000
const hour = 60 * minute
const winter = Date.parse('2026-03-28T07:00:00Z')
const summer = Date.parse('2026-03-29T06:00:00Z')
let sqlite: DatabaseSync
let env: Env
let sent: Mail[]
const mailer = { async send(mail: Mail) { sent.push(mail) } }

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const migration of migrations) sqlite.exec(migration)
  sqlite.exec("INSERT INTO auctions(id) VALUES ('round'), ('past'); INSERT INTO users (id, email, language, created_at) VALUES (1,'test@example.test','en',0)")
  sqlite.prepare('INSERT INTO sessions VALUES (?, 1, ?)').run(createHash('sha256').update(token).digest('hex'), Number.MAX_SAFE_INTEGER)
  env = { DB: bindDatabase(sqlite), LOCAL_SYNC: '1', LOCAL_NO_SCRAPE: '1' }
  sent = []
})

afterEach(() => {
  sqlite.close()
  vi.restoreAllMocks()
})

function request(path: string, method = 'GET', body?: unknown, signedIn = true) {
  return worker.fetch(new Request(home + '/api/' + path, {
    method, headers: { Origin: home, 'Content-Type': 'application/json', ...(signedIn ? { Cookie: 'auction_session=' + token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env, {} as ExecutionContext)
}

function lot(id: number, title: string, end: number, bid = 0, pickup: string | null = null) {
  sqlite.prepare(`INSERT INTO items (id, auction_id, lot_number, title, bid, start_price, ends_at, first_seen, status, pickup)
    VALUES (?, 'round', ?1, ?, ?, 500, ?, ?, 'active', ?)`).run(id, title, bid, end, winter, pickup)
}

it('stars only for the signed-in account and offers active lots, pickup dates and ended outcomes', async () => {
  lot(1, 'Desk', winter + hour, 100, JSON.stringify({
    text: 'Sker söndagen den 29 mars mellan 10:00 och 11:00 på Testgatan 1, Teststad.',
  }))
  sqlite.exec(`INSERT INTO items (id, auction_id, lot_number, title, first_seen, status, outcome, final_price)
    VALUES (2, 'past', 2, 'Sold lot', 0, 'closed', 'sold', 400)`)
  expect((await request('account/favorites/1', 'PUT', undefined, false)).status).toBe(401)
  expect((await request('account/favorites/1', 'PUT')).status).toBe(204)
  expect((await request('account/favorites/2', 'PUT')).status).toBe(204)
  expect(await (await request('account/favorite-ids')).json()).toEqual({ 1: null, 2: null })
  expect(await (await request('account/favorites')).json()).toMatchObject({
    items: [{ id: 1, status: 'active', pickupDate: summer + 2 * hour }, { id: 2, status: 'ended', outcome: 'sold', finalPrice: 400 }],
  })
  await request('account/favorites/1', 'DELETE')
  expect(await (await request('account/favorite-ids')).json()).toEqual({ 2: null })
  expect(await (await request('account/mail-preferences')).json()).toEqual({ digestEnabled: false, favoriteEndMinutes: 120, mailOptOut: false })
})

it('reserves urgent budget and rechecks an extended end immediately before mailing', async () => {
  lot(1, 'Desk', winter + 3 * hour)
  await request('account/favorites/1', 'PUT')
  for (let index = 0; index < 6; index++) expect(await takeMailBudget(env.DB, 1, winter)).toBe(true)
  expect(await takeMailBudget(env.DB, 1, winter)).toBe(false)
  await runFavoriteAlerts(env, () => winter, mailer)
  expect(sent).toHaveLength(0)
  expect((await request('account/mail-preferences', 'PUT', { digestEnabled: false, favoriteEndMinutes: 240 })).status).toBe(200)
  let calls = 0
  await runFavoriteAlerts(env, () => {
    if (++calls === 3) sqlite.prepare('UPDATE items SET ends_at=?').run(winter + 8 * hour)
    return winter
  }, mailer)
  expect(sent).toHaveLength(0)
  sqlite.prepare('UPDATE items SET ends_at=?').run(winter + 3 * hour)
  await Promise.all([runFavoriteAlerts(env, () => winter + minute, mailer), runFavoriteAlerts(env, () => winter + minute, mailer)])
  expect(sent).toHaveLength(1)
  expect(sent[0].body).toContain('ends soon')
  sqlite.prepare('UPDATE items SET ends_at=?').run(winter + 4 * hour)
  await runFavoriteAlerts(env, () => winter + 2 * minute, mailer)
  expect(sent).toHaveLength(1)
})

it('retries favourite mail, suppresses repeats and re-arms only for a raised cap crossed again', async () => {
  lot(1, 'Desk', winter + 20 * hour, 80)
  await request('account/favorites/1', 'PUT')
  const cap = async (maxPrice: number | null) => {
    const response = await request('account/favorites/1', 'PATCH', { maxPrice })
    expect(await response.json()).toEqual({ maxPrice })
  }
  const bid = (price: number) => sqlite.prepare('UPDATE items SET bid=? WHERE id=1').run(price)
  await cap(100)
  await runFavoriteAlerts(env, () => winter, mailer)
  expect(sent).toHaveLength(0)
  bid(110)
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const fail = { send: vi.fn(async () => { throw new Error('test delivery failure') }) }
  await runFavoriteAlerts(env, () => winter, fail)
  await runFavoriteAlerts(env, () => winter + 1, fail)
  expect(fail.send).toHaveBeenCalledTimes(1)
  expect(error).toHaveBeenCalledTimes(1)
  await runFavoriteAlerts(env, () => winter + minute, mailer)
  expect(sent[0].body).toContain('passed your maximum')
  bid(120)
  await cap(90)
  await runFavoriteAlerts(env, () => winter + 2 * minute, mailer)
  expect(sent).toHaveLength(1)
  await cap(null)
  await cap(90)
  await runFavoriteAlerts(env, () => winter + 3 * minute, mailer)
  expect(sent).toHaveLength(1)
  await cap(115)
  await runFavoriteAlerts(env, () => winter + 4 * minute, mailer)
  expect(sent).toHaveLength(1)
  bid(115)
  bid(125)
  await runFavoriteAlerts(env, () => winter + 5 * minute, mailer)
  expect(sent).toHaveLength(2)
  await request('account/favorites/1', 'DELETE')
  await request('account/favorites/1', 'PUT')
  await runFavoriteAlerts(env, () => winter + 6 * minute, mailer)
  expect(sent).toHaveLength(2)
})

it('sends one nonempty Stockholm morning digest on either side of DST and respects delivery and confidence', async () => {
  const search = async (name: string, delivery: 'digest' | 'instant') => {
    const response = await request('account/searches', 'POST', {
      ...searchFromParams(new URLSearchParams('q=desk')), name, delivery,
    })
    expect(response.status).toBe(201)
    expect(await response.json()).toMatchObject({ name, delivery })
  }
  await search('Desks', 'digest')
  await search('Furniture', 'digest')
  lot(1, 'Old desk', winter + 8 * hour)
  await runAlerts(env, winter - hour, mailer)
  await runDigest(env, () => winter - minute, mailer)
  expect(sent).toHaveLength(0)
  await request('account/mail-preferences', 'PUT', { digestEnabled: true, favoriteEndMinutes: 120 })
  lot(2, 'New desk', winter + 6 * hour, 50)
  lot(3, 'Lamp', summer + 30 * hour, 250)
  lot(4, 'Copper pot', winter + 30 * hour, 10)
  sqlite.exec(`INSERT INTO item_estimates (item_id, value, confidence, base_value, base_confidence, sources)
    VALUES (3, 1000, 'medium', 1000, 'medium', '{}'), (4, 1000, 'low', 1000, 'low', '{}')`)
  await request('account/favorites/2', 'PUT')
  await runAlerts(env, winter - minute, mailer)
  expect(sent).toHaveLength(0)
  await Promise.all([runDigest(env, () => winter, mailer), runDigest(env, () => winter, mailer)])
  expect(sent).toHaveLength(1)
  expect(sent[0].body).toContain('New match for Desks')
  expect(sent[0].body).toContain('New match for Furniture')
  expect(sent[0].body).toContain('Favourite ends within 24 hours')
  expect(sent[0].body).toContain('Lamp')
  expect(sent[0].body).not.toContain('Copper pot')
  expect(sent[0].body).not.toContain('Old desk')
  expect(sent[0].body.match(/New desk/g)).toHaveLength(1)
  lot(5, 'Sunday desk', summer + 3 * hour)
  await runAlerts(env, summer - minute, mailer)
  await runDigest(env, () => summer - minute, mailer)
  expect(sent).toHaveLength(1)
  await runDigest(env, () => summer, mailer)
  expect(sent).toHaveLength(2)
  expect(sent[1].body).toContain('Sunday desk')
  expect(sent[1].body).not.toContain('New desk')
  expect(sent[1].body).not.toContain('Lamp')
  await runDigest(env, () => summer + hour, mailer)
  await runDigest(env, () => summer + 24 * hour, mailer)
  expect(sent).toHaveLength(2)
})

it('holds a digest budget slot and delivers at 08:00 after the autumn clock change', async () => {
  const autumn = Date.parse('2026-10-25T07:00:00Z')
  await request('account/mail-preferences', 'PUT', { digestEnabled: true, favoriteEndMinutes: 120 })
  lot(1, 'Desk', autumn + 10 * hour)
  await request('account/favorites/1', 'PUT')
  for (let index = 0; index < 5; index++) expect(await takeMailBudget(env.DB, 1, autumn)).toBe(true)
  expect(await takeMailBudget(env.DB, 1, autumn)).toBe(false)
  await runDigest(env, () => autumn - minute, mailer)
  expect(sent).toHaveLength(0)
  await runDigest(env, () => autumn, mailer)
  await runDigest(env, () => autumn + minute, mailer)
  expect(sent).toHaveLength(1)
})

it('retries a failed digest with backoff and records one delivery', async () => {
  await request('account/mail-preferences', 'PUT', { digestEnabled: true, favoriteEndMinutes: 120 })
  lot(1, 'Desk', winter + 10 * hour)
  await request('account/favorites/1', 'PUT')
  const fail = { send: vi.fn(async () => { throw new Error('test delivery failure') }) }
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await runDigest(env, () => winter, fail)
  await runDigest(env, () => winter + minute - 1, fail)
  expect(fail.send).toHaveBeenCalledTimes(1)
  await runDigest(env, () => winter + minute, mailer)
  await runDigest(env, () => winter + 2 * minute, mailer)
  expect(sent).toHaveLength(1)
})

it('dedupes pickup addresses, spaces requests, caches success and never retries a failed address', async () => {
  const pickup = (address: string) => JSON.stringify({ text: 'Sker på ' + address, address })
  lot(1, 'Desk', winter + hour, 0, pickup('Testgatan 1, Teststad'))
  lot(2, 'Lamp', winter + hour, 0, pickup('Testgatan 1, Teststad.Obs! Porten.'))
  lot(3, 'Bowl', winter + hour, 0, pickup('Testgatan 2, Teststad'))
  lot(4, 'Sofa', winter + hour, 0, pickup('Testgatan 3, Teststad'))
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([{ lat: '59', lon: '18', place_rank: 30 }]))
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '180' } }))
    .mockResolvedValueOnce(Response.json([]))
  await runGeocoding(env.DB, false, winter, fetcher)
  expect(fetcher).not.toHaveBeenCalled()
  await Promise.all([runGeocoding(env.DB, true, winter, fetcher), runGeocoding(env.DB, true, winter, fetcher)])
  expect(fetcher).toHaveBeenCalledTimes(1)
  const [url, options] = fetcher.mock.calls[0]
  expect(options?.redirect).toBe('manual')
  expect((url as URL).origin).toBe('https://nominatim.openstreetmap.org')
  expect((url as URL).searchParams.get('q')).toBe('Testgatan 1, Teststad')
  expect(new Headers(options?.headers).get('User-Agent')).toMatch(/BetterKronofogdenAuction/)
  const placeIds = sqlite.prepare('SELECT pickup_place_id FROM items WHERE id IN (1, 2)').all()
  expect(placeIds[0]).toEqual(placeIds[1])
  await runGeocoding(env.DB, true, winter + minute - 1, fetcher)
  expect(fetcher).toHaveBeenCalledTimes(1)
  await runGeocoding(env.DB, true, winter + minute, fetcher)
  await runGeocoding(env.DB, true, winter + 4 * minute - 1, fetcher)
  expect(fetcher).toHaveBeenCalledTimes(2)
  await runGeocoding(env.DB, true, winter + 4 * minute, fetcher)
  await runGeocoding(env.DB, true, winter + 10 * minute, fetcher)
  expect(fetcher).toHaveBeenCalledTimes(3)
  expect(sqlite.prepare('SELECT geocode_status FROM pickup_places ORDER BY id').all())
    .toEqual([{ geocode_status: 'located' }, { geocode_status: 'failed' }, { geocode_status: 'missing' }])
  vi.spyOn(Date, 'now').mockReturnValue(winter)
  expect(await (await request('map')).json()).toMatchObject({
    items: [{ id: 1, pickupPoint: { lat: 59, lng: 18 } }, { id: 2, pickupPoint: { lat: 59, lng: 18 } },
      { id: 3, pickupPoint: null }, { id: 4, pickupPoint: null }],
  })
})

it('runs the local offline scheduled entry point without outbound fetches', async () => {
  const fetcher = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected outbound fetch'))
  const response = await worker.fetch(new Request(home + '/cdn-cgi/handler/scheduled', {
    method: 'POST', headers: { Origin: home },
  }), env, {} as ExecutionContext)
  expect(response.status).toBe(204)
  expect(fetcher).not.toHaveBeenCalled()
})

it('returns only confirmed comparable sales on the detail endpoint', async () => {
  lot(1, 'Apple iPhone 15', winter + hour)
  sqlite.exec(`INSERT INTO items (id, auction_id, lot_number, title, first_seen, ends_at, status, outcome, final_price)
    VALUES (2, 'past', 2, 'Apple iPhone 15', 0, 100, 'closed', 'sold', 2500),
           (3, 'past', 3, 'Apple iPhone 15', 0, 200, 'closed', 'unknown', 3500),
           (4, 'past', 4, 'Apple iPhone 15 Pro', 0, 300, 'closed', 'sold', 4500);
    INSERT INTO categories(id, name) VALUES ('phone', 'Phones');
    UPDATE items SET category_id = 'phone'`)
  expect(await (await request('items/1')).json()).toMatchObject({
    similarSales: [{ id: 2, title: 'Apple iPhone 15', price: 2500, date: 100 }],
  })
})

it('calculates straight-line distance including across the antimeridian and rejects bad points', () => {
  const point = { lat: 59.33, lng: 18.06 }
  expect(haversineKm(point, point)).toBe(0)
  expect(haversineKm(point, { lat: 57.71, lng: 11.97 })).toBeCloseTo(397, 0)
  expect(haversineKm({ lat: 0, lng: 179 }, { lat: 0, lng: -179 })).toBeCloseTo(222.39, 2)
  expect(validPoint({ lat: 100, lng: 0 })).toBe(false)
  expect(validPoint({ lat: NaN, lng: 0 })).toBe(false)
})

it('exports escaped and folded calendar events and skips ambiguous or nonexistent Stockholm times', () => {
  const summerEvent = parseEventText('Sker söndagen den 29 mars mellan 10:00 och 11:00 på Testgatan 1, Teststad.', summer)
  expect(summerEvent.startsAt).toBe(Date.parse('2026-03-29T08:00:00Z'))
  const calendar = calendarEvent({ itemId: 7, kind: 'pickup', startsAt: summerEvent.startsAt!, endsAt: summerEvent.endsAt,
    title: 'Bänk; stol, och bord \\ test\nSUMMARY: ' + 'å'.repeat(50), address: summerEvent.address }, winter)
  expect(calendar).toContain('DTSTART:20260329T080000Z\r\nDTEND:20260329T090000Z')
  expect(calendar).toContain('LOCATION:Testgatan 1\\, Teststad')
  expect(calendar.replace(/\r\n /g, '')).toContain('SUMMARY:Bänk\\; stol\\, och bord \\\\ test\\nSUMMARY: ')
  expect(calendar.split('\r\n').every(line => new TextEncoder().encode(line).length <= 75)).toBe(true)
  for (const [text, reference] of [
    ['Sker söndagen den 29 mars mellan 02:05 och 02:30 på Torget.', summer],
    ['Sker söndagen den 25 oktober mellan 02:05 och 02:30 på Torget.', Date.parse('2026-10-25')],
    ['Sker måndagen den 29 mars 2026 mellan 10:00 och 11:00 på Torget.', summer],
    ['Sker på Torget. Utlämning sker efter överenskommelse.', summer],
    ['Sker söndagen den 29 mars mellan 11:00 och 10:00 på Torget.', summer],
  ] as const) {
    expect(parseEventText(text, reference)).toMatchObject({ startsAt: null, endsAt: null })
  }
})
