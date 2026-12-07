import { extractDescriptionMetadata } from '../../shared/description'
import { parseAuctionList } from '../scraper/auctionList'
import { auctionPath, fetchThumbnail, objectPath, scrape, type FetchThumbnail, type Scrape } from '../scraper/fetcher'
import { parseBids, parseObjectDetail } from '../scraper/objectDetail'
import { PAGE_SIZE, parseObjectList } from '../scraper/objectList'
import { claim, enqueue, finish, MAPPING_INTERVAL, OUTCOME_ATTEMPTS, queueDetails, retry, type CrawlJob, type Lease } from './queue'
import { recordFailure, recordSuccess } from './state'
import { blob, catchUpThumbnail, thumbnailUrlFor } from './thumbnails'

interface Work {
  at: number
  count: number | null
  writes: D1PreparedStatement[]
  pending?: boolean
}

async function discover(db: D1Database, request: Scrape): Promise<Work> {
  const { text, receivedAt: at } = await request(auctionPath('w.AuctionList', { inC: 'KFM', inMode: 1 }))
  const catalogues = parseAuctionList(text)
  const upcoming = catalogues.filter(auction => auction.status !== 'ended')
  if (!upcoming.length) throw new Error('Empty upcoming catalogue list')
  return {
    at, count: catalogues.length,
    writes: [
      db.prepare(`
        INSERT INTO auctions(id, title, status, item_count, last_seen)
        SELECT json_extract(value, '$.id'), json_extract(value, '$.title'), json_extract(value, '$.status'),
          json_extract(value, '$.itemCount'), ?1 FROM json_each(?2) WHERE true
        ON CONFLICT(id) DO UPDATE SET title = excluded.title, status = excluded.status,
          item_count = excluded.item_count, last_seen = excluded.last_seen
        WHERE auctions.last_seen IS NULL OR (auctions.last_seen < ?1 AND
          (excluded.status != 'ended' OR auctions.status != 'ended' OR auctions.title IS NOT excluded.title
            OR auctions.item_count IS NOT excluded.item_count))
      `).bind(at, JSON.stringify(catalogues)),
      enqueue(db, upcoming.map(auction => ({ kind: 'list', auctionId: auction.id, page: 1 })), at),
    ],
  }
}

type ListJob = Extract<CrawlJob, { kind: 'list' | 'map' }>

async function listPage(db: D1Database, request: Scrape, job: ListJob): Promise<Work> {
  const params: Record<string, string | number> = { inC: 'KFM', inA: job.auctionId, inPageNo: job.page }
  if (job.kind === 'map') params[job.filter === 'category' ? 'inCategoryId' : 'inSite'] = job.code
  const { text, receivedAt: at } = await request(auctionPath('w.ObjectList', params))
  const nextMapping = job.kind === 'list' && job.page === 1
    ? await db.prepare('SELECT next_mapping_at FROM auctions WHERE id = ?').bind(job.auctionId).first<number>('next_mapping_at')
    : null
  const mapDue = nextMapping !== null && nextMapping <= at
  const page = parseObjectList(text, mapDue)
  const expected = Math.min(PAGE_SIZE, page.total - (job.page - 1) * PAGE_SIZE)
  if (page.page !== job.page || !page.cards.length || page.cards.length !== expected
    || page.categoryId !== (job.kind === 'map' && job.filter === 'category' ? job.code : null)
    || page.countyId !== (job.kind === 'map' && job.filter === 'county' ? job.code : null)
    || (job.auctionId !== 'WEB' && page.cards.some(card => card.auctionId !== job.auctionId))) {
    throw new Error(`Unexpected object list for ${job.auctionId} page ${job.page} (${page.cards.length}/${expected} cards)`)
  }

  const data = JSON.stringify(page.cards.map(card => [
    card.id, card.auctionId, card.lotNumber, card.itemNumber, card.title, card.address, card.thumbnails[0] ?? null,
  ]))
  const writes = [
    db.prepare(`INSERT OR IGNORE INTO auctions(id) SELECT DISTINCT json_extract(value, '$[1]') FROM json_each(?)`).bind(data),
    db.prepare(`
      INSERT OR IGNORE INTO locations(address)
      SELECT DISTINCT json_extract(value, '$[5]') FROM json_each(?) WHERE json_extract(value, '$[5]') IS NOT NULL
    `).bind(data),
    db.prepare(`
      INSERT INTO items(id, auction_id, lot_number, item_number, title, location_id, thumbnail_url, status, first_seen, category_id)
      SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'),
        json_extract(value, '$[3]'), json_extract(value, '$[4]'), l.id, json_extract(value, '$[6]'), 'pending', ?2, ?3
      FROM json_each(?1) LEFT JOIN locations l ON l.address = json_extract(value, '$[5]') WHERE true
      ON CONFLICT(id) DO UPDATE SET lot_number = excluded.lot_number, item_number = excluded.item_number,
        title = excluded.title, location_id = COALESCE(excluded.location_id, items.location_id),
        thumbnail_url = COALESCE(excluded.thumbnail_url, items.thumbnail_url),
        category_id = COALESCE(excluded.category_id, items.category_id)
      WHERE items.auction_id = excluded.auction_id AND (items.lot_number IS NOT excluded.lot_number
        OR items.item_number IS NOT excluded.item_number OR items.title IS NOT excluded.title
        OR (excluded.location_id IS NOT NULL AND items.location_id IS NOT excluded.location_id)
        OR (excluded.thumbnail_url IS NOT NULL AND items.thumbnail_url IS NOT excluded.thumbnail_url)
        OR (excluded.category_id IS NOT NULL AND items.category_id IS NOT excluded.category_id))
    `).bind(data, at, job.kind === 'map' && job.filter === 'category' ? job.code : null),
    queueDetails(db, data, at),
  ]
  if (job.kind === 'map' && job.filter === 'county') {
    writes.push(db.prepare(`
      UPDATE locations SET county = ?1 WHERE county IS NOT ?1
      AND address IN (SELECT json_extract(value, '$[5]') FROM json_each(?2))
    `).bind(job.code, data))
  }

  const next: CrawlJob[] = []
  if (job.page === 1) {
    for (let n = 2; n <= page.pageCount; n++) next.push({ ...job, page: n })
  }
  if (mapDue && page.categories.length && page.counties.length) {
    const categories = JSON.stringify(page.categories)
    // Insert roots before children so the immediate category foreign key is always satisfied.
    for (const predicate of ['IS NULL', 'IS NOT NULL']) {
      writes.push(db.prepare(`
        INSERT INTO categories(id, name, parent_id)
        SELECT json_extract(value, '$.id'), json_extract(value, '$.name'), json_extract(value, '$.parentId')
        FROM json_each(?) WHERE json_extract(value, '$.parentId') ${predicate}
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, parent_id = excluded.parent_id
        WHERE categories.name IS NOT excluded.name OR categories.parent_id IS NOT excluded.parent_id
      `).bind(categories))
    }
    writes.push(db.prepare(`
      INSERT INTO counties(id, name)
      SELECT json_extract(value, '$.id'), json_extract(value, '$.name') FROM json_each(?) WHERE true
      ON CONFLICT(id) DO UPDATE SET name = excluded.name WHERE counties.name IS NOT excluded.name
    `).bind(JSON.stringify(page.counties)))
    writes.push(db.prepare('UPDATE auctions SET next_mapping_at = ? WHERE id = ?').bind(at + MAPPING_INTERVAL, job.auctionId))
    for (const category of page.categories) {
      if (!category.parentId && category.count) next.push({
        kind: 'map', auctionId: job.auctionId, page: 1, filter: 'category', code: category.id,
      })
    }
    for (const county of page.counties) {
      if (county.count) next.push({ kind: 'map', auctionId: job.auctionId, page: 1, filter: 'county', code: county.id })
    }
  }
  if (next.length) writes.push(enqueue(db, next, at))
  return { at, count: page.cards.length, writes }
}

interface DetailTarget { auction_id: string; lot_number: number | null; ends_at: number | null; thumbnail_url: string | null; has_blob: number }

async function fetchDetail(request: Scrape, id: number, item: DetailTarget) {
  if (item.lot_number === null) throw new Error('Missing lot number for object detail')
  const { text, receivedAt: at } = await request(objectPath(item.auction_id, item.lot_number))
  const parsed = parseObjectDetail(text, item.ends_at ?? at)
  if (parsed.id !== id || parsed.auctionId !== item.auction_id || parsed.lotNumber !== item.lot_number) {
    throw new Error('Unexpected object detail identity')
  }
  return { parsed, at, text }
}

function saveBids(db: D1Database, id: number, html: string, at: number): D1PreparedStatement {
  return db.prepare(`
    INSERT INTO bid_history(item_id, amount, bid_at)
    SELECT ?1, json_extract(value, '$.amount'), json_extract(value, '$.at') FROM json_each(?2) WHERE true
    ON CONFLICT(item_id, amount) DO UPDATE SET bid_at = excluded.bid_at
  `).bind(id, JSON.stringify(parseBids(html, at)))
}

async function bidHistory(db: D1Database, request: Scrape, id: number, now: number): Promise<Work> {
  const item = await db.prepare(`
    SELECT auction_id, lot_number, ends_at FROM items WHERE id = ? AND status IN ('active', 'closed')
  `).bind(id).first<DetailTarget>()
  if (!item) return { at: now, count: null, writes: [] }
  const { at, text } = await fetchDetail(request, id, item)
  return { at, count: 1, writes: [saveBids(db, id, text, at)] }
}

async function detail(db: D1Database, request: Scrape, id: number, now: number, loadThumbnail?: FetchThumbnail): Promise<Work> {
  const item = await db.prepare(`
    SELECT auction_id, lot_number, ends_at, detailed_at, thumbnail_url,
      EXISTS (SELECT 1 FROM thumbnails WHERE item_id = items.id) AS has_blob
    FROM items WHERE id = ?
  `).bind(id).first<DetailTarget & { detailed_at: number | null }>()
  if (!item || item.detailed_at !== null) return { at: now, count: null, writes: [] }
  const { parsed, at, text } = await fetchDetail(request, id, item)
  const root = parsed.categories[0]?.id ?? null
  const leaf = parsed.categories.at(-1)?.id ?? null
  const { regnr, warningTags } = extractDescriptionMetadata(parsed.description)
  const thumbnailUrl = thumbnailUrlFor(item.thumbnail_url, parsed.images[0] ?? null)
  const thumbnail = !item.has_blob && thumbnailUrl && loadThumbnail ? await loadThumbnail(thumbnailUrl) : null
  const writes = parsed.categories.map((category, i) => db.prepare(`
    INSERT OR IGNORE INTO categories(id, name, parent_id) VALUES (?, ?, ?)
  `).bind(category.id, category.name, parsed.categories[i - 1]?.id ?? null))
  writes.push(db.prepare(`
    UPDATE items SET description = ?, category_id = COALESCE(?, category_id),
      leaf_category_id = COALESCE(?, leaf_category_id), thumbnail_url = COALESCE(thumbnail_url, ?),
      viewing = ?, pickup = ?, fees = ?,
      shipping_note = ?, shipping_offered = ?, detailed_at = ?, regnr = ?, warning_tags = ?
    WHERE id = ? AND detailed_at IS NULL
  `).bind(parsed.description, root, leaf, thumbnailUrl, parsed.viewing && JSON.stringify(parsed.viewing),
    parsed.pickup && JSON.stringify(parsed.pickup), parsed.fees, parsed.shippingNote,
    parsed.shippingOffered === null ? null : Number(parsed.shippingOffered), at, regnr, JSON.stringify(warningTags), id))
  writes.push(saveBids(db, id, text, at))
  writes.push(db.prepare(`
    INSERT OR IGNORE INTO item_images(item_id, position, url)
    SELECT ?, key, value FROM json_each(?)
  `).bind(id, JSON.stringify(parsed.images)))
  if (thumbnail) {
    writes.push(db.prepare(`
      INSERT OR IGNORE INTO thumbnails(item_id, content_type, data) VALUES (?, 'image/jpeg', ?)
    `).bind(id, blob(thumbnail)))
  }
  return { at, count: 1, writes }
}

async function confirmOutcome(
  db: D1Database, request: Scrape, id: number, lease: Lease, now: number, loadThumbnail?: FetchThumbnail,
): Promise<Work> {
  const item = await db.prepare(`
    SELECT auction_id, lot_number, ends_at, thumbnail_url,
      EXISTS (SELECT 1 FROM thumbnails WHERE item_id = items.id) AS has_blob
    FROM items WHERE id = ? AND status = 'closed' AND outcome = 'unknown'
  `).bind(id).first<DetailTarget>()
  if (!item) return { at: now, count: null, writes: [] }
  const { parsed, at, text } = await fetchDetail(request, id, item)
  const thumbnailUrl = thumbnailUrlFor(item.thumbnail_url, parsed.images[0] ?? null)
  const thumbnail = !item.has_blob && thumbnailUrl && loadThumbnail ? await loadThumbnail(thumbnailUrl) : null
  const writes = [saveBids(db, id, text, at)]
  if (thumbnail) {
    writes.push(db.prepare(`
      INSERT OR IGNORE INTO thumbnails(item_id, content_type, data) VALUES (?, 'image/jpeg', ?)
    `).bind(id, blob(thumbnail)))
  }
  if (parsed.outcome === 'unknown') return { at, count: null, writes, pending: true }
  writes.push(db.prepare(`
    UPDATE items SET outcome = ? WHERE id = ? AND status = 'closed' AND outcome = 'unknown' AND ends_at IS ?
    AND EXISTS (SELECT 1 FROM jobs WHERE id = ? AND lease_token = ?)
  `).bind(parsed.outcome, id, item.ends_at, lease.id, lease.token))
  return { at, count: 1, writes }
}

export async function crawl(
  db: D1Database, request: Scrape = scrape, now = Date.now,
  loadThumbnail: FetchThumbnail | undefined = request === scrape ? fetchThumbnail : undefined,
): Promise<void> {
  const tick = now()
  await enqueue(db, [{ kind: 'discover' }], tick).run()
  const lease = await claim(db, tick)
  if (!lease) {
    // Idle turn: recover one thumbnail for a lot stored before thumbnails were kept.
    if (loadThumbnail) {
      try { await catchUpThumbnail(db, loadThumbnail, tick) }
      catch (error) { console.error('Thumbnail catch-up failed', error instanceof Error ? error.message : '') }
    }
    return
  }
  const job = lease.job
  const canRetry = (job.kind !== 'outcome' && job.kind !== 'bids') || lease.attempts + 1 < OUTCOME_ATTEMPTS
  try {
    const work = job.kind === 'discover' ? await discover(db, request)
      : job.kind === 'bids' ? await bidHistory(db, request, job.id, tick)
      : job.kind === 'detail' ? await detail(db, request, job.id, tick, loadThumbnail)
      : job.kind === 'outcome' ? await confirmOutcome(db, request, job.id, lease, tick, loadThumbnail) : await listPage(db, request, job)
    const status = work.count === null ? [] : [recordSuccess(db, job.kind, work.at, work.count)]
    const complete = work.pending && canRetry ? retry(db, lease, work.at) : finish(db, lease, work.at)
    await db.batch([...work.writes, ...status, complete])
  } catch (error) {
    const at = now()
    await db.batch([recordFailure(db, job.kind, at, error), canRetry ? retry(db, lease, at) : finish(db, lease, at)])
  }
}
