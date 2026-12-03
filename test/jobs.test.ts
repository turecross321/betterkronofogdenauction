import { readFileSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import worker from '../src/worker'
import { crawl } from '../src/worker/jobs/crawl'
import { MINUTE } from '../src/worker/jobs/queue'
import { syncLive } from '../src/worker/jobs/syncLive'
import type { Scrape } from '../src/worker/scraper/fetcher'
import { fixture } from './fixtures'

const migration = readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8')
const endedMigration = readFileSync(new URL('../migrations/0002_ended_auctions.sql', import.meta.url), 'utf8')
const live = fixture('live-data.ajax')
const script = fixture('live.js')

// Run the actual job SQL against SQLite without starting a server or using the network.
function bindDatabase(sqlite: DatabaseSync): D1Database {
  function prepare(sql: string, values: SQLInputValue[] = []) {
    const all = async () => ({ results: sqlite.prepare(sql).all(...values) })
    return {
      bind: (...params: SQLInputValue[]) => prepare(sql, params),
      all,
      async first(column?: string) {
        const row = sqlite.prepare(sql).get(...values)
        return column ? row?.[column] ?? null : row ?? null
      },
      async run() { return sqlite.prepare(sql).run(...values) },
    }
  }
  return {
    prepare,
    async batch(statements: ReturnType<typeof prepare>[]) {
      sqlite.exec('BEGIN')
      try {
        const results = []
        for (const statement of statements) results.push(await statement.all())
        sqlite.exec('COMMIT')
        return results
      } catch (error) {
        sqlite.exec('ROLLBACK')
        throw error
      }
    },
  } as unknown as D1Database
}

let sqlite: DatabaseSync
let db: D1Database
let clock: number
const now = () => clock

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(migration)
  sqlite.exec(endedMigration)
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

it('avoids jitter writes, respects an extension, and snapshots a confirmed close only once', async () => {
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
    .toMatchObject({ final_price: 3500, closed_at: extendedEnd })
  clock += MINUTE
  expect(await sync(ended)).toBe(true)
  expect(sqlite.prepare('SELECT count(*) AS n FROM results WHERE item_id = 116982').get()).toEqual({ n: 1 })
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
  await tickJob('detail:116982')
  expect(requests[2]).toContain('&inSite=BD')
  expect(requests[3]).toContain('&inCategoryId=02')
  expect(requests[4]).toBe('/auk/w.object?inC=KFM&inA=20261109_1028&inO=1')
  expect(item(116982)).toMatchObject({ category_id: '010', leaf_category_id: '1395585', shipping_offered: 0 })
  expect(item(117156)).toMatchObject({ category_id: '02' })
  const response = await worker.fetch(new Request('https://worker.test/api/items'), { DB: db }, {} as ExecutionContext)
  const items = await response.json() as { id: number }[]
  expect(items).toHaveLength(365)
  expect(items.find(entry => entry.id === 116982)).toMatchObject({
    categoryIds: ['010', '1395585'], location: { county: 'BD' }, shippingOffered: false,
    url: 'https://auktion.kronofogden.se/auk/w.object?inC=KFM&inA=20261109_1028&inO=1',
    images: Array.from({ length: 9 }, (_, i) => expect.stringContaining(`116982_${i + 1}.jpg`)),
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
