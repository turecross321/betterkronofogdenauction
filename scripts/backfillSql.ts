import { extractDescriptionMetadata } from '../src/shared/description.ts'
import type { AuctionCatalogue } from '../src/worker/scraper/auctionList.ts'
import type { ObjectDetail } from '../src/worker/scraper/objectDetail.ts'
import type { ObjectCard } from '../src/worker/scraper/objectList.ts'

type Value = string | number | null

function literal(value: Value): string {
  if (value === null) return 'NULL'
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new Error('Invalid SQL integer')
    return String(value)
  }
  return `'${value.replaceAll('\0', '\ufffd').replaceAll("'", "''")}'`
}

export function auctionSql(auction: AuctionCatalogue, seen: number): string {
  return `INSERT INTO auctions(id, title, status, item_count, last_seen)
VALUES (${literal(auction.id)}, ${literal(auction.title)}, 'ended', ${literal(auction.itemCount)}, ${seen})
ON CONFLICT(id) DO UPDATE SET title = excluded.title, status = 'ended',
  item_count = excluded.item_count, last_seen = MAX(COALESCE(auctions.last_seen, 0), excluded.last_seen)
WHERE auctions.status != 'ended' OR auctions.title IS NOT excluded.title OR auctions.item_count IS NOT excluded.item_count;`
}

export function readExportedAuction(sql: string): AuctionCatalogue {
  const values = /^INSERT INTO auctions\(id, title, status, item_count, last_seen\)\r?\nVALUES \('([\w-]+)', '((?:[^'\r\n]|'')*)', 'ended', (\d+), \d+\)/.exec(sql)
  if (!values) throw new Error('Missing ended catalogue at the start of the SQL export')
  return { id: values[1], title: values[2].replaceAll("''", "'"), status: 'ended', itemCount: Number(values[3]) }
}

export function itemSql(
  card: ObjectCard, detail: ObjectDetail | null, thumbnail: Buffer | null, finalPrice: number | null,
  endsAt: number | null, seen: number,
): string {
  const { regnr, warningTags } = extractDescriptionMetadata(detail?.description ?? null)
  const outcome = detail?.outcome ?? 'unknown'
  const values = {
    id: card.id, auction_id: card.auctionId, lot_number: card.lotNumber,
    item_number: card.itemNumber, title: card.title, thumbnail_url: card.thumbnails[0] ?? null,
    status: 'closed', first_seen: seen, ends_at: endsAt, outcome,
    final_price: outcome === 'unsold' ? null : finalPrice,
    description: detail?.description ?? null, regnr, warning_tags: JSON.stringify(warningTags),
    category_id: detail?.categories[0]?.id ?? null, leaf_category_id: detail?.categories.at(-1)?.id ?? null,
    viewing: detail?.viewing ? JSON.stringify(detail.viewing) : null,
    pickup: detail?.pickup ? JSON.stringify(detail.pickup) : null,
    fees: detail?.fees ?? null, shipping_note: detail?.shippingNote ?? null,
    shipping_offered: detail?.shippingOffered == null ? null : Number(detail.shippingOffered),
    detailed_at: detail ? seen : null,
  }
  const columns = [...Object.keys(values), 'location_id']
  const place = literal(card.address ?? detail?.pickup?.address ?? null)
  const entries = [...Object.values(values).map(literal), `(SELECT id FROM locations WHERE address = ${place})`]
  const statements: string[] = []
  if (place !== 'NULL') statements.push(`INSERT OR IGNORE INTO locations(address) VALUES (${place});`)
  detail?.categories.forEach((category, i) => {
    const parent = detail.categories[i - 1]?.id ?? null
    statements.push(`INSERT OR IGNORE INTO categories(id, name, parent_id) VALUES (${literal(category.id)}, ${literal(category.name)}, ${literal(parent)});`)
  })

  // Keep the first observation, precise live end times, and any fields missing in this archive pass.
  const updates = columns.filter(column => !['id', 'auction_id', 'first_seen'].includes(column)).map(column => {
    let expression = `COALESCE(excluded.${column}, items.${column})`
    if (column === 'ends_at' || column === 'detailed_at') expression = `COALESCE(items.${column}, excluded.${column})`
    if (column === 'outcome') expression = "COALESCE(NULLIF(excluded.outcome, 'unknown'), items.outcome)"
    if (column === 'final_price') {
      expression = `CASE WHEN COALESCE(NULLIF(excluded.outcome, 'unknown'), items.outcome) = 'unsold'
        THEN NULL ELSE ${expression} END`
    }
    if (column === 'regnr' || column === 'warning_tags') {
      expression = `CASE WHEN excluded.description IS NULL THEN items.${column} ELSE excluded.${column} END`
    }
    return { column, expression }
  })
  statements.push(`INSERT INTO items(${columns.join(', ')})
VALUES (${entries.join(', ')})
ON CONFLICT(id) DO UPDATE SET
  ${updates.map(({ column, expression }) => `${column} = ${expression}`).join(',\n  ')}
WHERE items.auction_id = excluded.auction_id AND (
  ${updates.map(({ column, expression }) => `items.${column} IS NOT ${expression}`).join('\n  OR ')}
);`)

  if (detail?.images.length) {
    statements.push(`INSERT OR IGNORE INTO item_images(item_id, position, url)
SELECT i.id, img.key, img.value FROM items i, json_each(${literal(JSON.stringify(detail.images))}) AS img
WHERE i.id = ${card.id} AND i.auction_id = ${literal(card.auctionId)};`)
  }
  if (thumbnail) {
    statements.push(`INSERT OR IGNORE INTO thumbnails(item_id, content_type, data)
SELECT id, 'image/jpeg', X'${thumbnail.toString('hex')}' FROM items
WHERE id = ${card.id} AND auction_id = ${literal(card.auctionId)};`)
  }
  return statements.join('\n')
}
