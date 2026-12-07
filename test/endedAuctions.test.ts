import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { auctionSql, itemSql, readExportedAuction } from '../scripts/backfillSql'
import { parseEndResultPath, parseEndResultPdf } from '../scripts/endResult'
import { extractDescriptionMetadata } from '../src/shared/description'
import { carInfoUrl } from '../src/shared/links'
import { ftsSearchPhrase, normalizeSearchText } from '../src/shared/searchText'
import { scrape, scrapeUrl } from '../src/worker/scraper/fetcher'
import { parseObjectDetail } from '../src/worker/scraper/objectDetail'
import { parseEndedObjectList } from '../src/worker/scraper/objectList'
import { fixture } from './fixtures'

const auctionId = '20261109_1532'
const endsAt = Date.parse('2026-12-02T13:00:00Z')

it('matches PDF hammer prices to ended HTML cards by lot number', async () => {
  const { cards, pageCount } = parseEndedObjectList(fixture('ended-object-list.html'), auctionId, 1)
  expect(pageCount).toBe(1)
  expect(cards[0]).toMatchObject({ id: 117027, lotNumber: 2, itemNumber: 'F110242' })
  expect(cards[0]).not.toHaveProperty('finalPrice')
  const redirect = parseEndResultPath(fixture('end-result-redirect.html'))
  expect(redirect).toBe('/auktemp/SLUTPRISLISTA_SWEDISH_gXgCfgXhfX_gXgCffXk_fBhg.pdf')
  const prices = await parseEndResultPdf(readFileSync(new URL('./fixtures/end-result.pdf', import.meta.url)))
  expect(cards.map(card => prices.get(card.lotNumber)?.price)).toEqual([15_000, 11_250, 160_000, 76_000, 68_500])
})

it('validates scraper origins and rejects HTTP redirects without following them', async () => {
  expect(() => parseEndResultPath('<script>document.location="//other.example/auktemp/a.pdf"</script>')).toThrow()
  expect(() => parseEndResultPath('<script>document.location="/auktemp/a.pdf"; f()</script>')).toThrow()
  expect(() => scrapeUrl('https://auktion.kronofogden.se@other.example/auk')).toThrow()
  expect(() => scrapeUrl('https://name@auktion.kronofogden.se/auk')).toThrow()
  const fetchMock = vi.fn().mockResolvedValue(new Response(null, {
    status: 302, headers: { Location: 'https://other.example/' },
  }))
  vi.stubGlobal('fetch', fetchMock)
  try {
    await expect(scrape('/auk/w.ObjectList')).rejects.toThrow('HTTP 302')
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock).toHaveBeenCalledWith(
      new URL('https://auktion.kronofogden.se/auk/w.ObjectList'), expect.objectContaining({ redirect: 'manual' }),
    )
  } finally {
    vi.unstubAllGlobals()
  }
})

it('extracts vehicle registration and warning tags from ended detail descriptions', () => {
  const detail = parseObjectDetail(fixture('ended-object-detail.html'), endsAt)
  expect(detail).toMatchObject({ id: 117027, auctionId, lotNumber: 2, shippingOffered: false })
  expect(extractDescriptionMetadata(detail.description)).toEqual({
    regnr: 'GNW471', warningTags: ['defects', 'untested', 'missing_keys', 'no_shipping'],
  })
  expect(extractDescriptionMetadata('Reg.nr: abc 12d. Frakt erbjuds. Objektet är testat.')).toEqual({
    regnr: 'ABC12D', warningTags: [],
  })
  expect(extractDescriptionMetadata('Registreringsnummer: AB12 CDE').regnr).toBeNull()
  expect(carInfoUrl('ABC12D')).toBe('https://www.car.info/sv-se/license-plate/S/ABC12D')
  expect(carInfoUrl('ABC12D/7')).toBeNull()
  expect(carInfoUrl('ABC12D\n')).toBeNull()
  expect(carInfoUrl('AB12CDE')).toBeNull()
})

it('recovers the cached catalogue identity from a previous SQL export', () => {
  const auction = { id: auctionId, title: "Luleå's auction", status: 'ended', itemCount: 5 } as const
  expect(readExportedAuction(auctionSql(auction, endsAt))).toEqual(auction)
})

it('indexes existing titles, follows archive updates and accepts all console spellings', () => {
  const db = new DatabaseSync(':memory:')
  try {
    const migrate = (file: string) => db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'))
    migrate('0001_init.sql')
    db.exec(`INSERT INTO auctions(id) VALUES ('${auctionId}');
      INSERT INTO items(id, auction_id, title, bid, ends_at, status, first_seen)
      VALUES (117027, '${auctionId}', 'Old title PS5', 12345, 99, 'active', 42);`)
    migrate('0002_ended_auctions.sql')
    migrate('0004_item_outcome.sql')

    const search = (text: string) => db.prepare('SELECT rowid FROM items_fts WHERE items_fts MATCH ?').all(ftsSearchPhrase(text))
    for (const alias of ['playstation 5', 'PLAYSTATION5', 'PS5']) {
      expect(normalizeSearchText(alias)).toBe('playstation 5')
      expect(search(alias)).toEqual([{ rowid: 117027 }])
    }

    const card = parseEndedObjectList(fixture('ended-object-list.html'), auctionId, 1).cards[0]
    const detail = parseObjectDetail(fixture('ended-object-detail.html'), endsAt)
    const sql = itemSql(card, detail, null, 15000, endsAt, 100)
    db.exec(sql)
    db.exec(sql)
    db.exec(itemSql(card, null, null, null, endsAt, 101))
    expect(search('PS5')).toEqual([])
    expect(search('orion')).toEqual([{ rowid: 117027 }])
    expect(search('renovering')).toEqual([{ rowid: 117027 }])
    const stored = () => db.prepare('SELECT bid, final_price, first_seen, ends_at, status, outcome FROM items').get()
    expect(stored()).toEqual({
      bid: 12345, final_price: 15000, first_seen: 42, ends_at: 99, status: 'closed', outcome: 'sold',
    })
    expect(db.prepare('SELECT position, url FROM item_images WHERE item_id = 117027 ORDER BY position').all())
      .toEqual(detail.images.map((url, position) => ({ position, url })))
    expect(detail.images.length).toBeGreaterThan(1)
    db.exec(itemSql(card, { ...detail, outcome: 'unsold' }, null, null, endsAt, 102))
    db.exec(itemSql(card, null, null, null, endsAt, 103))
    expect(stored()).toMatchObject({ outcome: 'unsold', final_price: null, bid: 12345 })
  } finally {
    db.close()
  }
})
