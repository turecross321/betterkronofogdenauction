import { describe, expect, it } from 'vitest'
import { parseAuctionList } from '../src/worker/scraper/auctionList'
import { decodeEntities } from '../src/worker/scraper/html'
import { parseLiveData, parseLivePath } from '../src/worker/scraper/live'
import { inferYear, parseItemEvent, parseObjectDetail } from '../src/worker/scraper/objectDetail'
import { parseObjectList } from '../src/worker/scraper/objectList'
import { fixture } from './fixtures'

const reference = Date.parse('2026-12-03T09:38:00Z')

describe('saved auction pages', () => {
  it('distinguishes the active web catalogue from ended catalogues', () => {
    const auctions = parseAuctionList(fixture('auction-list.html'))
    expect(auctions.filter(auction => auction.status !== 'ended')).toEqual([
      { id: 'WEB', title: 'Webauktion', status: 'active', itemCount: 365 },
    ])
    expect(auctions).toContainEqual({
      id: '20261109_1532', title: 'Falun 2026-12-02 14:00 Kompanivägen 4, Falun', status: 'ended', itemCount: 5,
    })
  })

  it.each([
    ['p1', 48, 1, 8, 365, null, null],
    ['p8', 29, 8, 8, 365, null, null],
    ['cat02', 21, 1, 1, 21, '02', null],
    ['siteBD', 15, 1, 1, 15, null, 'BD'],
  ])('reads cards, pagination and selected filters from %s', (suffix, count, page, pageCount, total, categoryId, countyId) => {
    const parsed = parseObjectList(fixture(`object-list-${suffix}.html`))
    expect(parsed).toMatchObject({ page, pageCount, total, categoryId, countyId })
    expect(parsed.cards).toHaveLength(count)
    expect(new Set(parsed.cards.map(card => card.id)).size).toBe(count)
  })

  it('reads object and lot identities, thumbnails and dropdown hierarchies', () => {
    const parsed = parseObjectList(fixture('object-list-p1.html'))
    const bike = parsed.cards.find(card => card.id === 116982)
    expect(bike).toMatchObject({
      title: 'Cykel Crescent Tove', itemNumber: 'F110108', auctionId: '20261109_1028',
      lotNumber: 1, address: 'Sandviksgatan 81, Luleå',
    })
    expect(bike?.thumbnails[0]).toMatch(/116982_1_thumb\.jpg/)
    expect(bike).not.toHaveProperty('startPrice')
    expect(parsed.categories).toContainEqual({ id: '02', parentId: null, name: 'Accessoarer & Klockor', count: 21 })
    expect(parsed.categories).toContainEqual({ id: '1395597', parentId: '02', name: 'Klockor', count: 2 })
    expect(parsed.counties).toContainEqual({ id: 'BD', name: 'Norrbotten', count: 15 })
    expect(parseObjectList(fixture('object-list-p8.html')).cards[0].title).toBe('Outdoor & Camp Cooking')
    expect(decodeEntities('&#197;&#xE4;&ouml;')).toBe('Åäö')
  })

  it('reads the detail text, images, breadcrumb and Stockholm event times', () => {
    const detail = parseObjectDetail(fixture('object-detail.html'), reference)
    expect(detail).toMatchObject({
      id: 116982, auctionId: '20261109_1028', lotNumber: 1, title: 'Cykel Crescent Tove',
      outcome: 'unknown',
      categories: [{ id: '010', name: 'Cyklar' }, { id: '1395585', name: 'Damcykel' }],
      viewing: {
        address: 'Sandviksgatan 81, Luleå',
        startsAt: Date.parse('2026-12-01T13:00:00Z'), endsAt: Date.parse('2026-12-01T13:30:00Z'),
      },
      pickup: { startsAt: Date.parse('2026-12-08T13:00:00Z') },
      fees: 'Inga avgifter tillkommer!', shippingOffered: false,
    })
    expect(detail.images).toHaveLength(9)
    expect(detail.images[0]).toMatch(/116982_1\.jpg/)
    expect(detail.description).toMatch(/Ramstorlek 51 cm\nAluminiumram/)
    expect(detail.shippingNote).toContain('Vi kan inte erbjuda frakt')
    expect(detail).not.toHaveProperty('startPrice')
  })

  it.each(['sold', 'unsold'] as const)('reads the %s status heading and final price', outcome => {
    const source = fixture(`object-detail-${outcome}.html`)
    const detail = parseObjectDetail(source, reference)
    expect(detail.outcome).toBe(outcome)
    expect(detail.finalPrice).toBe(outcome === 'sold' ? 3000 : null)
    if (outcome === 'unsold') {
      expect(parseObjectDetail(source.replace('Återropad', '&Aring;terropad'), reference).outcome).toBe('unsold')
    }
    expect(parseObjectDetail(source.replace(`bid_txt_${detail.id}`, 'bid_txt_1'), reference)).toMatchObject({
      outcome: 'unknown', finalPrice: null,
    })
  })
})

describe('live data', () => {
  it('extracts the data path and parses all rows without running the source', () => {
    expect(parseLivePath(fixture('live.js'))).toBe('/auktemp/Qr1LqS_Z83J3.ajax')
    const rows = parseLiveData(fixture('live-data.ajax'))
    expect(rows).toHaveLength(365)
    expect(rows.find(row => row.id === 116982)).toEqual({
      id: 116982, bid: 0, startPrice: 3500, remainingSeconds: 237, auctionId: '20261109_1028',
      hidden: false, underReserve: false, buyNow: false, stopLevel: null,
    })
    expect(rows.at(-1)).toMatchObject({ id: 117511, remainingSeconds: 14 * 86400 + 3600 + 21 * 60 + 57 })
    const hidden = fixture('live-data.ajax').replace("'116975','0','0'", "'116975','-1','-1'")
    expect(parseLiveData(hidden)[0]).toMatchObject({ hidden: true, bid: null })
  })

  it('rejects truncation, duplicate IDs, extra code and ambiguous live paths', () => {
    const data = fixture('live-data.ajax')
    expect(() => parseLiveData(data.replace(/^Matrix\[7\].*\n/m, ''))).toThrow()
    expect(() => parseLiveData(data.replace("'116976'", "'116975'"))).toThrow()
    expect(() => parseLiveData(data + '\nsideEffect();')).toThrow()
    expect(() => parseLiveData(data.slice(0, -20))).toThrow()
    expect(() => parseLivePath('"/auktemp/one.ajax?" "/auktemp/two.ajax?"')).toThrow()
  })
})

describe('event year inference', () => {
  it('uses the year nearest the item across New Year and parses summer offsets', () => {
    expect(inferYear(1, 3, Date.parse('2026-12-29'))).toBe(2027)
    expect(inferYear(12, 30, Date.parse('2027-01-02'))).toBe(2026)
    expect(parseItemEvent('Sker onsdagen den 2 juni mellan 14:00 och 14:30 p&#229; Torget.',
      Date.parse('2027-05-30'))).toMatchObject({ startsAt: Date.parse('2027-06-02T12:00:00Z'), address: 'Torget' })
    expect(parseItemEvent('Sker den 31 februari mellan 14:00 och 14:30 på Torget.', reference).startsAt).toBeNull()
  })
})
