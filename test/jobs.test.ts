import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import worker from '../src/worker'
import { crawl } from '../src/worker/jobs/crawl'
import { enqueue, MINUTE, OUTCOME_ATTEMPTS, OUTCOME_DELAY } from '../src/worker/jobs/queue'
import { syncLive } from '../src/worker/jobs/syncLive'
import type { Scrape } from '../src/worker/scraper/fetcher'
import { parseObjectDetail } from '../src/worker/scraper/objectDetail'
import { fixture } from './fixtures'
import { bindDatabase } from './database'

const migration = readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8')
const endedMigration = readFileSync(new URL('../migrations/0002_ended_auctions.sql', import.meta.url), 'utf8')
const outcomeMigration = readFileSync(new URL('../migrations/0004_item_outcome.sql', import.meta.url), 'utf8')
const bidMigration = readFileSync(new URL('../migrations/0013_bid_history.sql', import.meta.url), 'utf8')
const live = fixture('live-data.ajax')
const script = fixture('live.js')

let sqlite: DatabaseSync
let db: D1Database
let clock: number
const now = () => clock

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(migration)
  sqlite.exec(endedMigration)
  sqlite.exec(outcomeMigration)
  sqlite.exec(bidMigration)
  db = bindDatabase(sqlite)
  clock = Date.parse('2026-12-03T09:38:00Z')
})
afterEach(() => sqlite.close())

const sync = (data = live) => syncLive(db, async path => ({
  text: path.startsWith('/auktemp/') ? data : script, receivedAt: clock,
}), now)
const item = (id: number) => sqlite.prepare('SELECT * FROM items WHERE id = ?').get(id)
const state = (source: string) => sqlite.prepare('SELECT * FROM sync_state WHERE source = ?').get(source)

it('preserves active items and results after failed, empty and implausibly small live parses', async () => {
  expect(await sync()).toBe(true)
  sqlite.exec(`UPDATE items SET ends_at = 1 WHERE id = 116982;
    INSERT INTO results(item_id, auction_id, final_price, closed_at)
    VALUES (116975, '20261109_1021', 12345, 1);`)
  const before = sqlite.prepare('SELECT * FROM items ORDER BY id').all()
  const results = sqlite.prepare('SELECT * FROM results').all()
  const empty = live.replace(/^Matrix\[.*\r?\n/gm, '')
  const small = live.replace(/^Matrix\[(?!0\]).*\r?\n/gm, '')
  for (const [index, bad] of ['malformed', empty, small].entries()) {
    clock += MINUTE
    expect(await sync(bad)).toBe(false)
    expect(state('live')).toMatchObject({ consecutive_failures: index + 1, last_count: 365 })
    expect(sqlite.prepare('SELECT * FROM items ORDER BY id').all()).toEqual(before)
    expect(sqlite.prepare('SELECT * FROM results').all()).toEqual(results)
  }
})

it('avoids jitter writes, respects an extension, and queues confirmation only once per close', async () => {
  expect(await sync()).toBe(true)
  const firstEnd = clock + 237_000
  expect(item(116982)).toMatchObject({ status: 'active', ends_at: firstEnd, start_price: 3500 })
  sqlite.exec(`CREATE TABLE writes(id INTEGER);
    CREATE TRIGGER count_item_updates AFTER UPDATE ON items BEGIN INSERT INTO writes VALUES (new.id); END;`)
  clock += 2_000
  expect(await sync()).toBe(true)
  expect(sqlite.prepare('SELECT * FROM writes').all()).toEqual([])

  const zero = live.replace("'116982','0','0','0','0','3','57'", "'116982','0','0','0','0','0','0'")
  const extended = live.replace("'116982','0','0','0','0','3','57'", "'116982','3 500 SEK','3500','0','0','2','0'")
  clock = firstEnd + 5_000
  expect(await sync(zero)).toBe(true)
  expect(item(116982)).toMatchObject({ status: 'active', ends_at: firstEnd })
  clock += MINUTE
  expect(await sync(extended)).toBe(true)
  const extendedEnd = clock + 2 * MINUTE
  expect(item(116982)).toMatchObject({ status: 'active', ends_at: extendedEnd, bid: 3500 })
  clock = extendedEnd + 2 * MINUTE
  const ended = extended.replace("'116982','3 500 SEK','3500','0','0','2','0'", "'116982','3 500 SEK','3500','0','0','0','0'")
  expect(await sync(ended)).toBe(true)
  expect(item(116982)).toMatchObject({ status: 'closed', ends_at: extendedEnd })
  expect(sqlite.prepare('SELECT * FROM results WHERE item_id = 116982').get())
    .toMatchObject({ final_price: null, closed_at: extendedEnd })
  expect(sqlite.prepare("SELECT run_at FROM jobs WHERE id = 'outcome:116982'").get())
    .toEqual({ run_at: clock + OUTCOME_DELAY })
  clock += MINUTE
  expect(await sync(ended)).toBe(true)
  expect(sqlite.prepare('SELECT count(*) AS n FROM results WHERE item_id = 116982').get()).toEqual({ n: 1 })

  sqlite.exec("UPDATE items SET outcome = 'sold', final_price = 3500 WHERE id = 116982")
  clock += MINUTE
  expect(await sync(extended)).toBe(true)
  expect(item(116982)).toMatchObject({ status: 'active', outcome: 'unknown', final_price: null })
  expect(sqlite.prepare('SELECT * FROM results WHERE item_id = 116982').get()).toBeUndefined()
  clock += 4 * MINUTE
  expect(await sync(ended)).toBe(true)
  expect(sqlite.prepare("SELECT run_at, attempts FROM jobs WHERE id = 'outcome:116982'").get())
    .toEqual({ run_at: clock + OUTCOME_DELAY, attempts: 0 })
})

async function closeFixtureLot(outcome: 'sold' | 'unsold') {
  const page = fixture(`object-detail-${outcome}.html`)
  const { id, auctionId, lotNumber } = parseObjectDetail(page, clock)
  sqlite.prepare('INSERT INTO auctions(id) VALUES (?)').run(auctionId)
  sqlite.prepare(`
    INSERT INTO items(id, auction_id, lot_number, ends_at, first_seen, status, bid, detailed_at)
    VALUES (?, ?, ?, ?, ?, 'active', 3500, ?)
  `).run(id, auctionId, lotNumber, clock - 2 * MINUTE, clock - 3 * MINUTE, clock - 3 * MINUTE)
  await enqueue(db, [{ kind: 'discover' }], clock + 60 * MINUTE).run()
  expect(await sync()).toBe(true)
  return { id, page, job: () => sqlite.prepare('SELECT * FROM jobs WHERE id = ?').get(`outcome:${id}`) }
}

it.each(['sold', 'unsold'] as const)('rechecks a closed lot and records %s with its confirmed hammer price', async outcome => {
  const { id, page, job } = await closeFixtureLot(outcome)
  expect(item(id)).toMatchObject({ status: 'closed', outcome: 'unknown', bid: 3500 })
  let requests = 0
  const request: Scrape = async path => {
    expect(path).toContain('/auk/w.object?')
    return { text: ++requests === 1 ? page.replace(/bid_txt_\d+/, 'active') : page, receivedAt: clock }
  }
  await crawl(db, request, now)
  expect(requests).toBe(0)
  clock += OUTCOME_DELAY
  await crawl(db, request, now)
  expect(item(id)?.outcome).toBe('unknown')
  expect(job()).toMatchObject({ run_at: clock + MINUTE, attempts: 1 })
  clock += MINUTE
  await crawl(db, request, now)
  expect(job()).toBeUndefined()
  expect(requests).toBe(2)
  expect(item(id)).toMatchObject({ outcome, bid: 3500, final_price: outcome === 'sold' ? 3000 : null })
  expect(sqlite.prepare('SELECT final_price FROM results WHERE item_id = ?').get(id)).toEqual({ final_price: null })
})

it('stops rechecking a lot when its outcome never becomes final', async () => {
  const { id, page, job } = await closeFixtureLot('sold')
  sqlite.prepare("UPDATE jobs SET run_at = ? WHERE id = 'discover'").run(clock + 10_000 * MINUTE)
  let requests = 0
  for (let attempt = 0; attempt < OUTCOME_ATTEMPTS; attempt++) {
    clock = Number(job()!.run_at)
    await crawl(db, async () => {
      requests++
      return { text: page.replace('&#75;lubbslag', 'Bud'), receivedAt: clock }
    }, now)
  }
  expect(job()).toBeUndefined()
  expect(requests).toBe(OUTCOME_ATTEMPTS)
  expect(item(id)).toMatchObject({ outcome: 'unknown', final_price: null })
})

it('finishes outcome jobs cleanly when lot_number is missing or upstream page is gone', async () => {
  sqlite.exec(`
    INSERT INTO auctions(id) VALUES ('WEB');
    INSERT INTO items(id, auction_id, lot_number, ends_at, first_seen, status, outcome)
    VALUES (991, 'WEB', NULL, 1000, 0, 'closed', 'unknown'),
           (992, 'WEB', 2, 1000, 0, 'closed', 'unknown');
    INSERT INTO jobs(id, kind, payload, priority, run_at)
    VALUES ('outcome:991', 'outcome', '{"kind":"outcome","id":991}', 2, 0),
           ('outcome:992', 'outcome', '{"kind":"outcome","id":992}', 2, 0);
  `)
  await enqueue(db, [{ kind: 'discover' }], clock + 10_000 * MINUTE).run()
  const request: Scrape = async path => {
    expect(path).toContain('inO=2')
    return { text: ' ', receivedAt: clock }
  }
  await crawl(db, request, now)
  await crawl(db, request, now)
  expect(sqlite.prepare("SELECT * FROM jobs WHERE kind = 'outcome'").all()).toEqual([])
  expect(state('outcome')).toBeUndefined()
})

it('queues legacy live closes through the migration and preserves an existing job', async () => {
  const { id, job } = await closeFixtureLot('sold')
  sqlite.exec(`
    INSERT INTO items(id, auction_id, lot_number, ends_at, first_seen, status, outcome, final_price)
    SELECT 10, auction_id, 10, 1000, 0, 'closed', 'unknown', NULL FROM items WHERE id = ${id}
    UNION ALL SELECT 11, auction_id, 11, 1000, 0, 'closed', 'unknown', 4500 FROM items WHERE id = ${id}
    UNION ALL SELECT 12, auction_id, 12, 1000, 0, 'closed', 'unsold', NULL FROM items WHERE id = ${id}
    UNION ALL SELECT 13, auction_id, 13, 1000, 0, 'closed', 'unknown', NULL FROM items WHERE id = ${id};
    INSERT INTO results(item_id, auction_id, final_price, closed_at)
    SELECT id, auction_id, 500, 1000 FROM items WHERE id IN (10, 11, 12);
  `)
  const before = job()
  const migration = readFileSync(new URL('../migrations/0005_queue_legacy_outcomes.sql', import.meta.url), 'utf8')
  sqlite.exec(migration)
  sqlite.exec(migration)
  expect(job()).toEqual(before)
  expect(sqlite.prepare("SELECT id, run_at FROM jobs WHERE kind = 'outcome' ORDER BY id").all()).toEqual([
    { id: 'outcome:10', run_at: 1000 + OUTCOME_DELAY }, { id: `outcome:${id}`, run_at: clock + OUTCOME_DELAY },
  ])
})

it('recovers missing thumbnails of stored lots on idle turns, newest first, and gives up after a few tries', async () => {
  sqlite.exec(readFileSync(new URL('../migrations/0012_thumbnail_misses.sql', import.meta.url), 'utf8'))
  sqlite.exec(`INSERT INTO auctions(id) VALUES ('A');
    INSERT INTO items(id, auction_id, lot_number, status, first_seen, thumbnail_url)
    VALUES (1, 'A', 1, 'closed', 0, 'https://pic09.auction2000.online/aukpic/kfm/A/1_1_thumb.jpg?1'),
      (2, 'A', 2, 'closed', 0, NULL), (3, 'A', 3, 'closed', 0, NULL), (4, 'A', 4, 'closed', 0, NULL);
    INSERT INTO item_images(item_id, position, url) VALUES (2, 0, 'https://pic09.auction2000.online/aukpic/kfm/A/2_1.jpg?2');
    INSERT INTO thumbnails(item_id, content_type, data) VALUES (4, 'image/jpeg', x'ffd8ffd9');`)
  const jpeg = Uint8Array.from([0xff, 0xd8, 0x01, 0xff, 0xd9])
  const loaded: string[] = []
  let broken = false
  const load = async (url: string) => { loaded.push(url); return broken ? null : jpeg }
  const request: Scrape = async () => { throw new Error('No page should be fetched') }
  // Keep the discovery job in the future so that every turn is idle.
  await enqueue(db, [{ kind: 'discover' }], clock + 10_000 * MINUTE).run()
  await crawl(db, request, now, load)
  expect(sqlite.prepare('SELECT * FROM jobs').all()).toHaveLength(1)
  expect(loaded).toEqual(['https://pic09.auction2000.online/aukpic/kfm/A/2_1_thumb.jpg?2'])
  expect(sqlite.prepare('SELECT item_id, data FROM thumbnails WHERE item_id = 2').get())
    .toEqual({ item_id: 2, data: jpeg })
  expect(item(2)).toMatchObject({ thumbnail_url: 'https://pic09.auction2000.online/aukpic/kfm/A/2_1_thumb.jpg?2' })

  await crawl(db, request, now, load)
  expect(loaded[1]).toContain('/A/1_1_thumb.jpg')
  await crawl(db, request, now, load)
  expect(loaded).toHaveLength(2) // Lot 3 has no picture and lot 4 already has its thumbnail.

  sqlite.exec('DELETE FROM thumbnails WHERE item_id = 1')
  broken = true
  for (let attempt = 1; attempt <= 3; attempt++) {
    clock += 61 * MINUTE
    sqlite.prepare('UPDATE jobs SET run_at = ?').run(clock + 10_000 * MINUTE)
    await crawl(db, request, now, load)
    expect(sqlite.prepare('SELECT attempts FROM thumbnail_misses WHERE item_id = 1').get()).toEqual({ attempts: attempt })
  }
  const calls = loaded.length
  clock += 61 * MINUTE
  sqlite.prepare('UPDATE jobs SET run_at = ?').run(clock + 10_000 * MINUTE)
  await crawl(db, request, now, load)
  expect(loaded).toHaveLength(calls)
})

it('queues and crawls one job per tick and preserves records on a partial object list', async () => {
  expect(await sync()).toBe(true)
  const requests: string[] = []
  let page1 = fixture('object-list-p1.html')
  const request: Scrape = async path => {
    requests.push(path)
    const file = path.includes('w.AuctionList') ? 'auction-list.html'
      : path.includes('inSite=BD') ? 'object-list-siteBD.html'
        : path.includes('inCategoryId=02') ? 'object-list-cat02.html'
          : path.includes('w.object?') ? 'object-detail.html' : null
    return { text: file ? fixture(file) : page1, receivedAt: clock }
  }
  await crawl(db, request, now)
  expect(requests).toEqual(['/auk/w.AuctionList?inC=KFM&inMode=1'])
  clock += MINUTE
  await crawl(db, request, now)
  expect(requests[1]).toBe('/auk/w.ObjectList?inC=KFM&inA=WEB&inPageNo=1')
  expect(item(116982)).toMatchObject({ title: 'Cykel Crescent Tove', status: 'active', start_price: 3500 })
  expect(sqlite.prepare("SELECT count(*) AS n FROM jobs WHERE kind = 'detail'").get()).toEqual({ n: 48 })
  expect(sqlite.prepare("SELECT count(*) AS n FROM jobs WHERE kind = 'list'").get()).toEqual({ n: 7 })

  const tickJob = async (id: string) => {
    clock += MINUTE
    sqlite.prepare('UPDATE jobs SET run_at = CASE WHEN id = ? THEN ? ELSE ? END').run(id, clock, clock + 10 * MINUTE)
    await crawl(db, request, now)
  }
  await tickJob('map:WEB:county:BD:1')
  await tickJob('map:WEB:category:02:1')
  const sampleJpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9])
  clock += MINUTE
  sqlite.prepare('UPDATE jobs SET run_at = CASE WHEN id = ? THEN ? ELSE ? END').run('detail:116982', clock, clock + 10 * MINUTE)
  await crawl(db, request, now, async () => sampleJpeg)
  expect(requests[2]).toContain('&inSite=BD')
  expect(requests[3]).toContain('&inCategoryId=02')
  expect(requests[4]).toBe('/auk/w.object?inC=KFM&inA=20261109_1028&inO=1')
  expect(item(116982)).toMatchObject({ category_id: '010', leaf_category_id: '1395585', shipping_offered: 0 })
  expect(sqlite.prepare('SELECT content_type, data FROM thumbnails WHERE item_id = 116982').get())
    .toEqual({ content_type: 'image/jpeg', data: sampleJpeg })
  expect(item(117156)).toMatchObject({ category_id: '02' })
  for (const file of ['0006_accounts_alerts.sql', '0007_valuation.sql', '0008_favorites_digest_places.sql']) {
    sqlite.exec(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'))
  }
  const response = await worker.fetch(new Request('https://worker.test/api/items?summary=1'), { DB: db, LOCAL_SYNC: '1' }, {} as ExecutionContext)
  expect(await response.json()).toMatchObject({ summary: { count: 365 }, nextCursor: expect.any(String) })
  const detail = await worker.fetch(new Request('https://worker.test/api/items/116982'), { DB: db, LOCAL_SYNC: '1' }, {} as ExecutionContext)
  expect(await detail.json()).toMatchObject({
    categoryIds: ['010', '1395585'], location: { county: 'BD' }, shippingOffered: false,
    url: 'https://auktion.kronofogden.se/auk/w.object?inC=KFM&inA=20261109_1028&inO=1',
    images: Array.from({ length: 9 }, (_, i) => `/api/items/116982/images/${i}`),
  })

  const before = sqlite.prepare('SELECT * FROM items ORDER BY id').all()
  page1 = page1.slice(0, page1.indexOf('<div id="116983" class="obj_thumbnail'))
  sqlite.exec(`INSERT INTO jobs(id, kind, payload, priority, run_at)
    VALUES ('list:WEB:1', 'list', '{"kind":"list","auctionId":"WEB","page":1}', 1, 0)`)
  await tickJob('list:WEB:1')
  expect(state('list')).toMatchObject({ consecutive_failures: 1, last_count: 48 })
  expect(sqlite.prepare('SELECT * FROM items ORDER BY id').all()).toEqual(before)
  expect(requests).toHaveLength(6)
})

it('records each new live price once, at the time it was first seen', async () => {
  const bid = (amount: number) => live.replace("'116982','0','0'", `'116982','${amount} SEK','${amount}'`)
  const first = clock
  await sync(bid(3500))
  clock += MINUTE
  await sync(bid(3500))
  clock += MINUTE
  await sync(bid(4000))
  expect(sqlite.prepare('SELECT amount, bid_at FROM bid_history WHERE item_id = 116982 ORDER BY amount').all())
    .toEqual([{ amount: 3500, bid_at: first }, { amount: 4000, bid_at: clock }])
})

it('stores the bid history of a closed lot that queued for it', async () => {
  sqlite.exec(`INSERT INTO auctions(id) VALUES ('WEB');
    INSERT INTO items(id, auction_id, lot_number, status, first_seen, bid) VALUES (117027, 'WEB', 1, 'closed', 0, 15000);`)
  sqlite.exec(bidMigration.slice(bidMigration.indexOf('INSERT OR IGNORE')))
  sqlite.exec(`INSERT INTO jobs(id, kind, payload, priority, run_at) VALUES ('discover', 'discover', '{}', 0, ${clock + MINUTE})`)
  const page = fixture('ended-object-detail.html')
  const { auctionId, lotNumber } = parseObjectDetail(page, clock)
  sqlite.exec(`INSERT INTO auctions(id) VALUES ('${auctionId}'); UPDATE items SET auction_id = '${auctionId}', lot_number = ${lotNumber}`)
  await crawl(db, async () => ({ text: page, receivedAt: clock }), now)
  expect(sqlite.prepare('SELECT item_id, amount FROM bid_history').all()).toEqual([{ item_id: 117027, amount: 15000 }])
  expect(sqlite.prepare("SELECT * FROM jobs WHERE kind = 'bids'").all()).toEqual([])
})
