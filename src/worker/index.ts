import { Hono } from 'hono'
import type { Item } from '../shared/types'
import { crawl } from './jobs/crawl'
import { syncLive } from './jobs/syncLive'
import { objectPath, ORIGIN } from './scraper/fetcher'

interface Env { DB: D1Database }

const app = new Hono<{ Bindings: Env }>()

type ItemRow = Omit<Item, 'url' | 'images' | 'categoryIds' | 'location' | 'viewing' | 'pickup' |
  'underReserve' | 'buyNow' | 'shippingOffered'> & {
  images: string
  categoryId: string | null
  leafCategoryId: string | null
  address: string | null
  county: string | null
  lat: number | null
  lng: number | null
  viewing: string | null
  pickup: string | null
  underReserve: number
  buyNow: number
  shippingOffered: number | null
}

app.get('/api/items', async c => {
  const { results } = await c.env.DB.prepare(`
    SELECT i.id, i.auction_id AS auctionId, i.lot_number AS lotNumber, i.item_number AS itemNumber,
      i.title, i.description, i.thumbnail_url AS thumbnailUrl, i.bid, i.start_price AS startPrice,
      i.ends_at AS endsAt, i.first_seen AS firstSeen, i.under_reserve AS underReserve, i.buy_now AS buyNow,
      i.stop_level AS stopLevel, i.viewing, i.pickup, i.fees, i.shipping_note AS shippingNote,
      i.shipping_offered AS shippingOffered, i.category_id AS categoryId, i.leaf_category_id AS leafCategoryId,
      l.address, l.county, l.lat, l.lng,
      (SELECT json_group_array(url ORDER BY position) FROM item_images WHERE item_id = i.id) AS images
    FROM items i LEFT JOIN locations l ON l.id = i.location_id
    WHERE i.status = 'active' ORDER BY i.ends_at, i.id
  `).all<ItemRow>()
  const items = results.map(({ address, county, lat, lng, categoryId, leafCategoryId, ...row }): Item => ({
    ...row,
    url: row.lotNumber === null ? null : ORIGIN + objectPath(row.auctionId, row.lotNumber),
    images: JSON.parse(row.images),
    categoryIds: [...new Set([categoryId, leafCategoryId].filter(id => id !== null))],
    location: address === null ? null : { address, county, lat, lng },
    viewing: row.viewing === null ? null : JSON.parse(row.viewing),
    pickup: row.pickup === null ? null : JSON.parse(row.pickup),
    underReserve: Boolean(row.underReserve),
    buyNow: Boolean(row.buyNow),
    shippingOffered: row.shippingOffered === null ? null : Boolean(row.shippingOffered),
  }))
  return c.json(items, 200, { 'Cache-Control': 'private, max-age=30' })
})

app.get('/api/status', async c => {
  const db = c.env.DB
  const [activeItems, sync] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS count FROM items WHERE status = 'active'").first<number>('count'),
    db.prepare('SELECT * FROM sync_state ORDER BY source').all(),
  ])
  return c.json({ activeItems, sync: sync.results }, 200, { 'Cache-Control': 'no-store' })
})

export default {
  fetch: app.fetch,
  async scheduled(_event, env) {
    // Crawl still gets its tick if a live request or D1 write fails.
    try {
      await syncLive(env.DB)
    } finally {
      await crawl(env.DB)
    }
  },
} satisfies ExportedHandler<Env>
