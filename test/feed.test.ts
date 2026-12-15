import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { FeedPage } from '../src/shared/feed'
import worker from '../src/worker'
import { bindDatabase } from './database'

const migrations = ['0001_init', '0002_ended_auctions', '0003_feed', '0004_item_outcome', '0006_accounts_alerts', '0007_valuation',
  '0008_favorites_digest_places', '0013_bid_history']
  .map(name => readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8'))
const thumbnail = 'https://pic09.auction2000.online/aukpic/kfm/round/4_1_thumb.jpg'
let sqlite: DatabaseSync
let db: D1Database

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  migrations.slice(0, 2).forEach(sql => sqlite.exec(sql))
  db = bindDatabase(sqlite)
  sqlite.exec(`
    INSERT INTO auctions(id) VALUES ('round');
    INSERT INTO counties VALUES ('AB','Stockholm'), ('BD','Norrbotten');
    INSERT INTO locations(id,address,county) VALUES (1,'Stockholm','AB'), (2,'Luleå','BD');
    INSERT INTO categories VALUES ('01','Electronics',NULL), ('010','Consoles','01'), ('02','Furniture',NULL);
    INSERT INTO items(id, auction_id, lot_number, status, first_seen, ends_at, title, description,
      bid, start_price, final_price, category_id, leaf_category_id, location_id, shipping_offered, warning_tags) VALUES
      (1,'round',1,'active',100,500,'PS5','Svart handkontroll',500,750,NULL,'01','010',1,1,'["untested"]'),
      (2,'round',2,'active',100,500,'TV 50','ÅTERBRUK',0,300,NULL,'01','01',2,0,'["defects"]'),
      (3,'round',3,'closed',90,110,'Spelkonsol PlayStation5','tv-kabel',NULL,NULL,150,'01','010',1,1,'["defects","untested"]'),
      (4,'round',4,'closed',90,NULL,'PlayStation 5','<img src=x onerror=alert(1)>',250,NULL,NULL,'01','010',1,1,'["untested"]'),
      (5,'round',5,'closed',110,120,'PlayStation','Reservdelar',NULL,NULL,NULL,'01','010',2,NULL,'[]'),
      (6,'round',6,'closed',110,120,'Stol','Trä',NULL,NULL,90,'02','02',2,NULL,'[]'),
      (7,'round',7,'hidden',110,500,'PS5','Dold',NULL,NULL,NULL,'01','010',2,1,'[]'),
      (8,'round',8,'pending',110,500,'PS5','Väntar',NULL,NULL,NULL,'01','010',2,1,'[]'),
      (9,'round',9,'active',110,NULL,'Soffbord',NULL,0,NULL,NULL,'02','02',2,NULL,'[]');
    INSERT INTO results (item_id, auction_id, final_price, closed_at) VALUES (4,'round',250,105), (3,'round',999,110);
    INSERT INTO thumbnails VALUES (3,'image/jpeg',X'FFD8FFD9');
    UPDATE items SET thumbnail_url = '${thumbnail}', regnr='ABC12D', viewing='{"text":"Onsdag"}',
      pickup='{"text":"Fredag"}' WHERE id=4;
    UPDATE items SET thumbnail_url = 'https://pic09.auction2000.online.evil.test/image.jpg' WHERE id=5;
    INSERT INTO item_images(item_id,position,url) VALUES (4,1,'${thumbnail}'), (4,2,'javascript:alert(1)');
  `)
  migrations.slice(2).forEach(sql => sqlite.exec(sql))
  sqlite.exec("UPDATE items SET outcome = 'unsold', final_price = 80, bid = 80 WHERE id = 5")
})
afterEach(() => sqlite.close())

const request = (path: string, method = 'GET') => worker.fetch(new Request(`https://worker.test${path}`, {
  method, headers: method === 'POST' ? { Origin: 'https://worker.test' } : {},
}), { DB: db, LOCAL_SYNC: '1' }, {} as ExecutionContext)
const search = async (filters: Record<string, string> = {}) => {
  const response = await request(`/api/items?${new URLSearchParams(filters)}`)
  expect(response.status).toBe(200)
  return await response.json() as FeedPage
}
const ids = (page: FeedPage) => page.items.map(item => item.id)

it('matches aliases, partial words and short terms across title and description', async () => {
  for (const q of ['PS5', 'playstation5', 'PLAYSTATION   5']) {
    expect(new Set(ids(await search({ status: 'all', q })))).toEqual(new Set([1, 3, 4]))
  }
  expect(ids(await search({ q: 'svart PS5' }))).toEqual([1])
  expect(ids(await search({ status: 'ended', q: 'tv konsol' }))).toEqual([3])
  expect(ids(await search({ status: 'all', q: '5' }))).toEqual([4])
  expect(ids(await search({ q: 'tv' }))).toEqual([2])
  expect(ids(await search({ q: 'åt' }))).toEqual([])
  expect(ids(await search({ q: '" OR *' }))).toEqual([])
  expect(ids(await search({ q: '%' }))).toEqual([])
})

it('uses whole words for short terms in both pages and summaries, including exclusions', async () => {
  sqlite.exec(`
    UPDATE items SET title = 'Elcykel', description = 'TV, tv-bänk' WHERE id = 6;
    UPDATE items SET description = 'Bredbildstv, TV2, å t' WHERE id = 5;
    UPDATE items SET description = 'Mini_tv, ÅT!' WHERE id = 4;
  `)
  const matches = await search({ status: 'ended', q: 'TV', summary: '1' })
  expect(new Set(ids(matches))).toEqual(new Set([3, 4, 6]))
  expect(matches.summary?.count).toBe(3)
  expect(ids(await search({ status: 'ended', q: 'åt' }))).toEqual([4])
  expect(ids(await search({ status: 'ended', q: 't' }))).toEqual([5])
  expect(ids(await search({ status: 'ended', q: 'cykel', exclude: 'tv' }))).toEqual([])
  expect(ids(await search({ status: 'ended', q: 'cykel' }))).toEqual([6])
})

it('counts each outcome and summarizes only confirmed hammer prices', async () => {
  const page = await search({ status: 'all', q: 'playstation', summary: '1' })
  expect(page.summary).toEqual({ count: 4, soldCount: 1, unsoldCount: 1, unknownEndedCount: 1,
    pricedCount: 1, min: 150, median: 150, max: 150 })
  expect(page.items.find(item => item.id === 3)).toMatchObject({ outcome: 'sold', finalPrice: 150 })
  expect(page.items.find(item => item.id === 4)).toMatchObject({
    outcome: 'unknown', bid: 250, finalPrice: null, endedAt: 105, regnr: 'ABC12D',
  })
  expect(page.items.find(item => item.id === 5)).toMatchObject({ outcome: 'unsold', finalPrice: null, endedAt: 120 })
  expect((await search({ status: 'ended', summary: '1' })).summary)
    .toEqual({ count: 4, soldCount: 2, unsoldCount: 1, unknownEndedCount: 1,
      pricedCount: 2, min: 90, median: 120, max: 150 })
  expect((await search({ q: 'unmatched', summary: '1' })).summary)
    .toEqual({ count: 0, soldCount: 0, unsoldCount: 0, unknownEndedCount: 0,
      pricedCount: 0, min: null, median: null, max: null })

  sqlite.exec("UPDATE items SET outcome = 'sold' WHERE id = 4")
  const confirmed = await search({ status: 'ended', summary: '1' })
  expect(confirmed.summary).toMatchObject({ soldCount: 3, pricedCount: 2, unknownEndedCount: 0 })
  expect(confirmed.items.find(item => item.id === 4)).toMatchObject({ outcome: 'sold', bid: 250, finalPrice: null })
})

it('combines facets, price, shipping, and multiple warnings', async () => {
  const filters = 'status=all&category=01&county=AB&maxPrice=200&shipping=1&warning=defects&warning=untested'
  expect(ids(await (await request(`/api/items?${filters}`)).json() as FeedPage)).toEqual([3])
  expect(ids(await search({ category: '010', maxPrice: '500' }))).toEqual([1])
  expect(ids(await search({ maxPrice: '300' }))).toEqual([2])
  expect(ids(await search({ status: 'ended', maxPrice: '300' }))).toEqual([6, 3])
  expect(ids(await search({ status: 'all', maxPrice: '300' }))).toEqual([2, 6, 3])
  const response = await request('/api/facets?status=ended')
  expect(await response.json()).toEqual({
    categories: [{ id: '010', name: 'Consoles', count: 3 }, { id: '01', name: 'Electronics', count: 3 }, { id: '02', name: 'Furniture', count: 1 }],
    counties: [{ id: 'BD', name: 'Norrbotten', count: 2 }, { id: 'AB', name: 'Stockholm', count: 2 }],
  })
})

it('uses a stable keyset across ties and unknown values in each sort', async () => {
  const ordered = {
    ending: [1, 2, 5, 6, 3, 4, 9], newest: [9, 6, 5, 2, 1, 4, 3],
    'price-asc': [6, 3, 2, 1, 4, 5, 9], 'price-desc': [1, 2, 3, 6, 9, 5, 4],
    bid: [1, 4, 5, 9, 2, 6, 3], 'recently-ended': [6, 5, 3, 4, 9, 2, 1],
  }
  for (const [sort, expected] of Object.entries(ordered)) {
    const collected: number[] = []
    let cursor: string | null = null
    for (let page = 0; page < 4; page++) {
      const current = await search({ status: 'all', sort, limit: '2', ...(cursor ? { cursor } : {}) })
      collected.push(...ids(current))
      cursor = current.nextCursor
    }
    expect(cursor).toBeNull()
    expect(collected, sort).toEqual(expected)
  }
  expect((await request('/api/items?cursor=invalid')).status).toBe(400)
  expect((await request('/api/items?sort=bogus')).status).toBe(400)
  expect((await request('/api/items?maxPrice=-5')).status).toBe(400)
})

it('serves stored thumbnails, allows only the expected remote image host, and returns item detail', async () => {
  const stored = await request('/api/items/3/thumbnail')
  expect(stored.headers.get('Content-Type')).toBe('image/jpeg')
  expect([...new Uint8Array(await stored.arrayBuffer())]).toEqual([255, 216, 255, 217])
  const remote = await request('/api/items/4/thumbnail')
  expect(remote.status).toBe(302)
  expect(remote.headers.get('Location')).toBe(thumbnail)
  expect((await request('/api/items/5/thumbnail')).status).toBe(404)
  expect((await request('/api/items/7')).status).toBe(404)
  expect((await request('/cdn-cgi/handler/scheduled', 'POST')).status).toBe(404)
  const detail = await request('/api/items/4')
  expect(await detail.json()).toMatchObject({
    description: '<img src=x onerror=alert(1)>', images: ['/api/items/4/images/1'], thumbnailUrl: '/api/items/4/thumbnail',
    url: 'https://auktion.kronofogden.se/auk/w.object?inC=KFM&inA=round&inO=4', regnr: 'ABC12D',
    outcome: 'unknown', bid: 250, finalPrice: null,
    viewing: { text: 'Onsdag' }, pickup: { text: 'Fredag' }, warnings: ['untested'],
  })
  const remoteImage = await request('/api/items/4/images/1')
  expect(remoteImage.status).toBe(302)
  expect(remoteImage.headers.get('Location')).toBe(thumbnail)
  const storedBytes = Uint8Array.from([0xff, 0xd8, 0x01, 0xff, 0xd9])
  const storedImage = await worker.fetch(new Request('https://worker.test/api/items/4/images/1'), {
    DB: db, LOCAL_SYNC: '1',
    IMAGES: { get: async () => storedBytes, put: async () => {}, has: async () => true },
  }, {} as ExecutionContext)
  expect(storedImage.status).toBe(200)
  expect(storedImage.headers.get('Content-Type')).toBe('image/jpeg')
  expect([...new Uint8Array(await storedImage.arrayBuffer())]).toEqual([0xff, 0xd8, 0x01, 0xff, 0xd9])
})

it('derives vehicle facts for existing rows in both API views', async () => {
  sqlite.exec(`
    INSERT INTO categories VALUES ('cars','Personbil/lätt lastbil',NULL), ('light','Lätt lastbil','cars');
    UPDATE items SET title = 'VW Caddy', regnr = 'AER674', category_id = 'cars', leaf_category_id = 'light',
      description = 'Drivmedel Diesel
Växellåda Manuell
Avläst mätarställning 18671 mil
Första gången i trafik 2013-12-05' WHERE id = 1;
  `)
  const page = await search({ q: 'caddy' })
  expect(page.items[0].vehicle).toMatchObject({
    kind: 'car', searchName: 'Volkswagen Caddy', year: { value: 2013, source: 'registration' },
    mileage: { value: 18_671, uncertain: false }, gearbox: 'manual', fuel: ['diesel'],
  })
  expect(page.items[0]).not.toHaveProperty('description')
  expect(await (await request('/api/items/1')).json()).toMatchObject({ vehicle: page.items[0].vehicle })
  expect((await search()).items.find(item => item.id === 2)?.vehicle).toBeNull()
})
