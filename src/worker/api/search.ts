import { Hono } from 'hono'
import { defaultSort, sorts, statuses, warningTags, type Facet, type FeedDetail, type FeedItem, type FeedSort, type SearchSummary } from '../../shared/feed'
import { expectedUrl, IMAGE_ORIGIN } from '../../shared/links'
import { choice, currentPrice, displayPrice, filters, finalPrice, integer, InvalidQuery, statusFilter, visible } from './filters'
import type { WarningTag } from '../../shared/description'
import type { ItemEvent, Bid } from '../../shared/types'
import type { FavoriteItem } from '../../shared/planning'
import { extractVehicleDetails } from '../../shared/vehicleDetails'
import { fetchImage, objectPath, ORIGIN } from '../scraper/fetcher'
import type { App } from './auth'
import { traderaEnabled } from '../valuation/tradera'
import { estimateFromRow, parseBasis, valuationFields, valuationJoins, type EstimateRow } from '../valuation/view'
import { localSales } from '../valuation/history'
import { parseEventText } from '../scraper/objectDetail'

const api = new Hono<App>()
const cache = { 'Cache-Control': 'private, max-age=30' }
const personal = { 'Cache-Control': 'no-store' }
// The archive column is populated from PDFs. The legacy results column contains last observed bids.
const outcome = `CASE WHEN i.status = 'closed' THEN
  CASE WHEN i.outcome = 'unknown' AND i.final_price IS NOT NULL THEN 'sold' ELSE i.outcome END
  ELSE 'unknown' END`
const endedAt = 'COALESCE(i.ends_at, r.closed_at)'
const resultsJoin = 'LEFT JOIN results r ON r.item_id = i.id'
const afterKnown = Number.MAX_SAFE_INTEGER
const beforeKnown = -afterKnown
const ending = `COALESCE(i.ends_at, ${afterKnown})`
const orders = {
  ending: { key: ending, direction: 'ASC' },
  newest: { key: 'i.first_seen', direction: 'DESC' },
  'price-asc': { key: `COALESCE(${displayPrice}, ${afterKnown})`, direction: 'ASC' },
  'price-desc': { key: `COALESCE(${displayPrice}, ${beforeKnown})`, direction: 'DESC' },
  bid: { key: `COALESCE(i.bid, ${beforeKnown})`, direction: 'DESC' },
  'recently-ended': { key: `COALESCE(CASE WHEN i.status = 'closed' THEN i.ends_at END, ${beforeKnown})`, direction: 'DESC' },
} as const

function readCursor(encoded: string, sort: FeedSort | 'deals' | 'deals-low'): [number, number] {
  if (encoded.length > 100) throw new InvalidQuery()
  try {
    const value = JSON.parse(atob(encoded))
    if (!Array.isArray(value) || value.length !== 3 || value[0] !== sort ||
      !Number.isSafeInteger(value[1]) || !Number.isSafeInteger(value[2]) || value[2] <= 0) throw new InvalidQuery()
    return [value[1], value[2]]
  } catch {
    throw new InvalidQuery()
  }
}

type CardRow = Omit<FeedItem, 'warnings' | 'vehicle' | 'pickupPoint'> & {
  images: string
  warningTags: string; hasBlob: number; description: string | null; rootCategory: string | null; leafCategory: string | null
  lat: number | null; lng: number | null
} & Pick<EstimateRow, 'estimateValue' | 'confidence'> & { estimateBasis?: string | null }
const cardColumns = `i.id, i.lot_number AS lotNumber, i.title, i.first_seen AS firstSeen, i.ends_at AS endsAt,
  CASE WHEN i.status = 'closed' THEN 'ended' ELSE 'active' END AS status,
  CASE WHEN i.status = 'closed' THEN ${endedAt} END AS endedAt,
  ${outcome} AS outcome, ${finalPrice} AS finalPrice,
  i.bid, i.start_price AS startPrice, i.regnr, l.address, i.warning_tags AS warningTags, i.thumbnail_url AS thumbnailUrl,
  p.address AS pickupAddress, p.lat, p.lng,
  i.description, root.name AS rootCategory, leaf.name AS leafCategory,
  EXISTS (SELECT 1 FROM thumbnails WHERE item_id = i.id) AS hasBlob,
  (SELECT json_group_array(json_array(position, url) ORDER BY position) FROM item_images WHERE item_id = i.id) AS images`
const categoryJoins = 'LEFT JOIN categories root ON root.id = i.category_id LEFT JOIN categories leaf ON leaf.id = i.leaf_category_id'
const placeJoins = 'LEFT JOIN locations l ON l.id = i.location_id LEFT JOIN pickup_places p ON p.id = i.pickup_place_id'

function card({ warningTags: encodedWarnings, hasBlob, thumbnailUrl, description, rootCategory, leafCategory,
  estimateValue, confidence, estimateBasis, lat, lng, images, ...row }: CardRow): FeedItem {
  const warnings = (JSON.parse(encodedWarnings) as WarningTag[]).filter(tag => (warningTags as readonly string[]).includes(tag))
  return {
    ...row, warnings, estimate: estimateValue == null ? null : { value: estimateValue, confidence, basis: parseBasis(estimateBasis) },
    pickupPoint: lat === null || lng === null ? null : { lat, lng },
    vehicle: extractVehicleDetails(row.title, description, [rootCategory, leafCategory], row.regnr),
    thumbnailUrl: hasBlob || expectedUrl(thumbnailUrl, IMAGE_ORIGIN) ? `/api/items/${row.id}/thumbnail` : null,
    images: (JSON.parse(images) as [number, string][]).flatMap(([position, image]) =>
      expectedUrl(image, IMAGE_ORIGIN) ? [`/api/items/${row.id}/images/${position}`] : []),
  }
}

// Compute price statistics only on request. Unknown prices and active bids stay out of the median.
function summarize(db: D1Database, { where, values }: ReturnType<typeof filters>) {
  return db.prepare(`
    WITH matches AS MATERIALIZED (
      SELECT i.status, ${outcome} AS outcome, ${finalPrice} AS price
      FROM items i WHERE ${where}
    ), stats AS (
      SELECT COUNT(*) AS count, COUNT(price) AS pricedCount, MIN(price) AS min, MAX(price) AS max,
        COUNT(*) FILTER (WHERE outcome = 'sold') AS soldCount,
        COUNT(*) FILTER (WHERE outcome = 'unsold') AS unsoldCount,
        COUNT(*) FILTER (WHERE status = 'closed' AND outcome = 'unknown') AS unknownEndedCount
      FROM matches
    ), middle AS (
      SELECT price FROM matches WHERE price IS NOT NULL ORDER BY price
      LIMIT (SELECT 2 - pricedCount % 2 FROM stats) OFFSET (SELECT MAX(0, (pricedCount - 1) / 2) FROM stats)
    )
    SELECT *, (SELECT AVG(price) FROM middle) AS median FROM stats
  `).bind(...values).first<SearchSummary>()
}

api.onError((error, c) => {
  if (error instanceof InvalidQuery) return c.json({ error: 'invalid_query' }, 400)
  console.error(error)
  return c.json({ error: 'database_error' }, 500)
})

api.get('/items', async c => {
  const db = c.env.DB
  const params = new URL(c.req.url).searchParams
  const status = choice(statuses, params.get('status'), 'active')
  const sort = choice(sorts, params.get('sort'), defaultSort(status))
  const limit = Math.max(1, Math.min(60, integer(params.get('limit') ?? '36')))
  const filter = filters(params, status)
  const orderSpec = sort === 'ending' && status === 'all'
    ? { key: `CASE WHEN i.status = 'closed' THEN ${afterKnown} - COALESCE(i.ends_at, 0) ELSE ${ending} END`, direction: 'ASC' }
    : orders[sort]
  const { key, direction } = orderSpec
  const cursor = params.get('cursor')
  const comparison = direction === 'ASC' ? '>' : '<'
  const position = cursor === null ? null : readCursor(cursor, sort)
  // The scalar range lets SQLite seek into expression indexes before checking the ID tie-breaker.
  const seek = position ? `AND ${key} ${comparison}= ? AND (${key}, i.id) ${comparison} (?, ?)` : ''
  const binds = position ? [...filter.values, position[0], ...position] : filter.values
  const order = `${key} ${direction}, i.id ${direction}`
  const estimate = valuationFields(traderaEnabled(c.env))
  const [page, summary] = await Promise.all([
    db.prepare(`
      WITH page AS MATERIALIZED (
        SELECT i.id, ${key} AS sortKey FROM items i
        WHERE ${filter.where} ${seek} ORDER BY ${order} LIMIT ?
      )
      SELECT ${cardColumns}, page.sortKey, ${estimate.value} AS estimateValue, ${estimate.confidence} AS confidence,
        ${estimate.basis} AS estimateBasis
      FROM page JOIN items i ON i.id = page.id
      ${placeJoins} ${resultsJoin} ${categoryJoins} ${valuationJoins()}
      ORDER BY page.sortKey ${direction}, i.id ${direction}
    `).bind(...binds, limit + 1).all<CardRow & { sortKey: number }>(),
    params.get('summary') === '1' ? summarize(db, filter) : null,
  ])
  const last = page.results[limit - 1]
  const nextCursor = page.results.length > limit ? btoa(JSON.stringify([sort, last.sortKey, last.id])) : null
  const items = page.results.slice(0, limit).map(({ sortKey, ...row }) => card(row))
  return c.json({ items, nextCursor, ...(summary && { summary }) }, 200, personal)
})

api.get('/deals', async c => {
  const params = new URL(c.req.url).searchParams
  const includeLow = choice(['0', '1'], params.get('low'), '0') === '1'
  const limit = Math.max(1, Math.min(60, integer(params.get('limit') ?? '36')))
  const cursor = params.get('cursor')
  const sort = includeLow ? 'deals-low' : 'deals'
  const position = cursor === null ? null : readCursor(cursor, sort)
  const seek = position ? 'AND (discount, id) < (?, ?)' : ''
  const estimate = valuationFields(traderaEnabled(c.env))
  const { results } = await c.env.DB.prepare(`
    WITH candidates AS (
      SELECT i.id, ${estimate.value} AS estimateValue, ${estimate.confidence} AS confidence, ${currentPrice} AS price,
        ${estimate.basis} AS estimateBasis
      FROM items i ${valuationJoins()} WHERE i.status = 'active' AND i.title IS NOT NULL AND i.lot_number IS NOT NULL
      AND (i.ends_at IS NULL OR i.ends_at > ?)
      -- Deals compare with real prices elsewhere. A start price alone never makes a deal.
      AND v.item_id IS NOT NULL AND ${estimate.market}
    ), page AS MATERIALIZED (
      SELECT id, estimateValue, confidence, estimateBasis, CAST(round(10000 * (1 - 1.0 * price / estimateValue)) AS INTEGER) AS discount
      FROM candidates WHERE price >= 0 AND price < estimateValue
      ${includeLow ? '' : "AND confidence IN ('medium', 'high')"} ${seek}
      ORDER BY discount DESC, id DESC LIMIT ?
    )
    SELECT ${cardColumns}, page.estimateValue, page.confidence, page.estimateBasis, page.discount
    FROM page JOIN items i ON i.id = page.id
    ${placeJoins} ${resultsJoin} ${categoryJoins}
    ORDER BY page.discount DESC, i.id DESC
  `).bind(Date.now(), ...(position ?? []), limit + 1).all<CardRow & { discount: number }>()
  const last = results[limit - 1]
  const nextCursor = results.length > limit ? btoa(JSON.stringify([sort, last.discount, last.id])) : null
  return c.json({ items: results.slice(0, limit).map(card), nextCursor }, 200, personal)
})

api.get('/facets', async c => {
  const status = choice(statuses, c.req.query('status') ?? null, 'active')
  const { results } = await c.env.DB.prepare(`
    WITH counts AS MATERIALIZED (
      SELECT category_id, leaf_category_id, location_id, COUNT(*) AS count
      FROM items i WHERE ${statusFilter(status)} GROUP BY category_id, leaf_category_id, location_id
    ), categories_count AS (
      SELECT category_id AS id, count FROM counts WHERE category_id IS NOT NULL
      UNION ALL
      SELECT leaf_category_id AS id, count FROM counts WHERE leaf_category_id IS NOT NULL AND leaf_category_id IS NOT category_id
    )
    SELECT 'category' AS kind, c.id, c.name, SUM(cc.count) AS count
    FROM categories_count cc JOIN categories c ON c.id = cc.id GROUP BY c.id
    UNION ALL
    SELECT 'county' AS kind, c.id, c.name, SUM(counts.count) AS count FROM counts
    JOIN locations l ON l.id = counts.location_id JOIN counties c ON c.id = l.county GROUP BY c.id
    ORDER BY name COLLATE NOCASE
  `).all<Facet & { kind: 'category' | 'county' }>()
  return c.json({
    categories: results.filter(row => row.kind === 'category').map(({ kind, ...row }) => row),
    counties: results.filter(row => row.kind === 'county').map(({ kind, ...row }) => row),
  }, 200, { 'Cache-Control': 'private, max-age=120' })
})

type DetailRow = CardRow & EstimateRow & {
  auctionId: string; itemNumber: string | null
  categoryId: string | null; leafCategoryId: string | null; county: string | null
  viewing: string | null; pickup: string | null; fees: string | null
  shippingNote: string | null; shippingOffered: number | null; pickupGeocode: FeedDetail['pickupGeocode']
}
const itemEvent = (json: string | null, reference: number): ItemEvent | null =>
  json === null ? null : parseEventText((JSON.parse(json) as ItemEvent).text, reference)

api.get('/account/favorite-ids', async c => {
  const { results } = await c.env.DB.prepare('SELECT item_id, max_price FROM favorites WHERE user_id = ? AND removed = 0')
    .bind(c.get('account')!.id).all<{ item_id: number; max_price: number | null }>()
  return c.json(Object.fromEntries(results.map(row => [row.item_id, row.max_price])), 200, personal)
})

api.get('/account/favorites', async c => {
  const after = integer(c.req.query('after') ?? '0')
  const estimate = valuationFields(traderaEnabled(c.env))
  const { results } = await c.env.DB.prepare(`
    SELECT ${cardColumns}, f.max_price AS maxPrice, i.pickup,
      ${estimate.value} AS estimateValue, ${estimate.confidence} AS confidence, ${estimate.basis} AS estimateBasis
    FROM favorites f JOIN items i ON i.id = f.item_id
    ${placeJoins} ${resultsJoin} ${categoryJoins} ${valuationJoins()}
    WHERE f.user_id = ?1 AND f.removed = 0 AND f.item_id > ?2 AND ${visible} ORDER BY f.item_id LIMIT 61
  `).bind(c.get('account')!.id, after).all<CardRow & { pickup: string | null; maxPrice: number | null }>()
  const items: FavoriteItem[] = results.slice(0, 60).map(({ pickup, maxPrice, ...row }) => {
    const event = itemEvent(pickup, row.endsAt ?? row.endedAt ?? row.firstSeen)
    return { ...card(row), maxPrice, pickupAddress: row.pickupAddress ?? event?.address ?? null, pickupDate: event?.startsAt ?? null }
  })
  return c.json({ items, next: results.length > 60 ? items.at(-1)!.id : null }, 200, personal)
})

// Active lots as cards for the map page. Lots without a located pickup place are included with no point.
api.get('/map', async c => {
  const after = integer(c.req.query('after') ?? '0')
  const estimate = valuationFields(traderaEnabled(c.env))
  const { results } = await c.env.DB.prepare(`
    SELECT ${cardColumns}, ${estimate.value} AS estimateValue, ${estimate.confidence} AS confidence,
      ${estimate.basis} AS estimateBasis
    FROM items i ${placeJoins} ${resultsJoin} ${categoryJoins} ${valuationJoins()}
    WHERE i.status = 'active' AND (i.ends_at IS NULL OR i.ends_at > ?) AND i.id > ? AND i.title IS NOT NULL
    ORDER BY i.id LIMIT 101
  `).bind(Date.now(), after).all<CardRow>()
  const items = results.slice(0, 100).map(card)
  return c.json({ items, next: results.length > 100 ? items.at(-1)!.id : null }, 200, cache)
})

api.get('/items/:id', async c => {
  const estimate = valuationFields(traderaEnabled(c.env))
  const value = await c.env.DB.prepare(`
    SELECT ${cardColumns}, i.auction_id AS auctionId, i.item_number AS itemNumber,
      COALESCE(i.category_id, leaf.parent_id) AS categoryId, i.leaf_category_id AS leafCategoryId,
      l.county, i.viewing, i.pickup, i.fees,
      i.shipping_note AS shippingNote, i.shipping_offered AS shippingOffered,
      ${estimate.value} AS estimateValue, ${estimate.confidence} AS confidence, ${estimate.sources} AS sources,
      p.geocode_status AS pickupGeocode
    FROM items i ${placeJoins} ${resultsJoin} ${categoryJoins} ${valuationJoins()}
    WHERE i.id = ? AND ${visible}
  `).bind(integer(c.req.param('id'))).first<DetailRow>()
  if (!value) return c.notFound()
  const { auctionId, itemNumber, categoryId, leafCategoryId, county, viewing, pickup, fees,
    shippingNote, shippingOffered, sources, ...row } = value
  const eventReference = row.endsAt ?? row.endedAt ?? row.firstSeen
  const comparisons = await localSales(c.env.DB, {
    id: row.id, title: row.title, description: row.description, category_id: categoryId, leaf_category_id: leafCategoryId,
    regnr: row.regnr, warning_tags: row.warningTags,
  })
  // Bids are listed by amount at the source; a later, lower proxy bid never became the price.
  const { results: bids } = await c.env.DB.prepare(
    'SELECT bid_at AS at, amount FROM bid_history WHERE item_id = ? ORDER BY bid_at, amount DESC',
  ).bind(row.id).all<Bid>()
  let highest = 0
  const detail: FeedDetail = {
    bidHistory: bids.filter(bid => bid.amount > highest && (highest = bid.amount)),
    ...card(row), description: row.description, itemNumber, fees, shippingNote,
    estimate: estimateFromRow(value, row.startPrice), pickupGeocode: value.pickupGeocode,
    categoryIds: [...new Set([categoryId, leafCategoryId].filter(id => id !== null))],
    // The most specific category, unless it is only a catch-all.
    category: leafCategoryId !== null && row.leafCategory !== null && !row.leafCategory.startsWith('Övrig')
      ? { id: leafCategoryId, name: row.leafCategory } : null,
    location: row.address === null ? null : { address: row.address, county },
    shippingOffered: shippingOffered === null ? null : Boolean(shippingOffered),
    viewing: itemEvent(viewing, eventReference), pickup: itemEvent(pickup, eventReference),
    similarSales: comparisons.slice(0, 5).map(sale => ({ id: sale.id, title: sale.title, price: sale.final_price, date: sale.sold_at })),
    url: row.lotNumber === null ? null : ORIGIN + objectPath(auctionId, row.lotNumber),
  }
  return c.json(detail, 200, personal)
})

api.get('/items/:id/thumbnail', async c => {
  const row = await c.env.DB.prepare(`
    SELECT t.content_type AS contentType, t.data, i.thumbnail_url AS url
    FROM items i LEFT JOIN thumbnails t ON t.item_id = i.id WHERE i.id = ? AND ${visible}
  `).bind(integer(c.req.param('id'))).first<{ contentType: string; data: number[] | null; url: string | null }>()
  if (row?.data) {
    return new Response(Uint8Array.from(row.data), { headers: {
      'Content-Type': row.contentType, 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff',
    } })
  }
  const url = expectedUrl(row?.url ?? null, IMAGE_ORIGIN)
  if (url) return new Response(null, { status: 302, headers: { ...cache, Location: url } })
  return c.notFound()
})

api.get('/items/:id/images/:position', async c => {
  const id = integer(c.req.param('id'))
  const position = integer(c.req.param('position'))
  const row = await c.env.DB.prepare(`
    SELECT img.url FROM item_images img JOIN items i ON i.id = img.item_id
    WHERE img.item_id = ? AND img.position = ? AND ${visible}
  `).bind(id, position).first<{ url: string }>()
  if (!row) return c.notFound()
  const url = expectedUrl(row.url, IMAGE_ORIGIN)
  if (!url) return c.notFound()
  if (c.env.IMAGES) {
    const stored = await c.env.IMAGES.get(id, position)
    if (stored) {
      return new Response(new Uint8Array(stored), { headers: {
        'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff',
      } })
    }
    const bytes = await fetchImage(url)
    if (bytes) {
      await c.env.IMAGES.put(id, position, bytes)
      await c.env.DB.prepare('UPDATE item_images SET downloaded = 1 WHERE item_id = ? AND position = ?')
        .bind(id, position).run().catch(() => {})
      return new Response(new Uint8Array(bytes), { headers: {
        'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff',
      } })
    }
    return c.notFound()
  }
  return new Response(null, { status: 302, headers: { ...cache, Location: url } })
})

export { api as searchApi }
