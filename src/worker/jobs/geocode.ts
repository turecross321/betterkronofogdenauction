import { validPoint } from '../../shared/query'
import type { ItemEvent } from '../../shared/types'
import { eventAddress } from '../scraper/objectDetail'
import { MINUTE } from './queue'

function pickupAddress(pickup: string | null, listingAddress: string | null) {
  const event: ItemEvent | null = pickup === null ? null : JSON.parse(pickup)
  if (event && /^Sker på Ingen utlämning\b/i.test(event.text)) return null
  const source = event?.address ?? event?.text.match(/^Sker på (.+)/i)?.[1] ?? listingAddress
  const address = source && eventAddress(source)
  if (!address) return null
  // Listings sometimes prefix the street with the room or entrance for the handover.
  return address.replace(/\s*\([^)]*\)/g, '').split(',').slice(-2).map(part => part.trim())
    .join(', ').normalize('NFC').replace(/\s+/g, ' ')
}

async function preparePlaces(db: D1Database) {
  const { results } = await db.prepare(
    "SELECT i.id, i.pickup, i.location_id, l.address FROM items i LEFT JOIN locations l ON l.id = i.location_id " +
    "WHERE i.status IN ('active', 'closed') AND i.pickup_place_checked = 0 ORDER BY i.status, i.id LIMIT 32",
  ).all<{ id: number; pickup: string | null; location_id: number | null; address: string | null }>()
  if (!results.length) return
  const places = JSON.stringify(results.map(row => {
    const address = pickupAddress(row.pickup, row.address)
    return [row.id, row.pickup, row.location_id, address, address?.toLocaleLowerCase('sv-SE')]
  }))
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO pickup_places(address, address_key) SELECT json_extract(value, '$[3]'), json_extract(value, '$[4]') FROM json_each(?)")
      .bind(places),
    db.prepare(`
      UPDATE items SET pickup_place_checked = 1, pickup_place_id = p.id
      FROM json_each(?) j LEFT JOIN pickup_places p ON p.address_key = json_extract(j.value, '$[4]')
      WHERE items.id = json_extract(j.value, '$[0]') AND items.pickup IS json_extract(j.value, '$[1]')
        AND items.location_id IS json_extract(j.value, '$[2]') AND items.pickup_place_checked = 0
    `).bind(places),
  ])
}

const pendingPlace = `SELECT p.id FROM pickup_places p WHERE geocode_status = 'pending'
  AND EXISTS (SELECT 1 FROM items WHERE pickup_place_id = p.id AND status = 'active' AND (ends_at IS NULL OR ends_at > ?))
  ORDER BY p.id LIMIT 1`

function retryDelay(value: string | null, now: number) {
  if (!value) return 0
  return (/^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now) || 0
}

export async function runGeocoding(db: D1Database, external: boolean, now = Date.now(), request = fetch) {
  await preparePlaces(db)
  if (!external) return
  const slot = await db.prepare(`
    UPDATE geocode_state SET next_at = ? WHERE id = 1 AND next_at <= ?
      AND EXISTS (${pendingPlace}) RETURNING failures
  `).bind(now + MINUTE, now, now).first<{ failures: number }>()
  if (!slot) return

  // Claim the address before the HTTP request. A crash or failure won't requeue it.
  const place = await db.prepare(`UPDATE pickup_places SET geocode_status = 'failed'
    WHERE id = (${pendingPlace}) RETURNING id, address`).bind(now).first<{ id: number; address: string }>()
  if (!place) return
  const url = new URL('https://nominatim.openstreetmap.org/search')
  url.search = new URLSearchParams({ q: place.address, format: 'jsonv2', countrycodes: 'se', limit: '1' }).toString()
  let backoff = 0
  try {
    const response = await request(url, {
      headers: { 'User-Agent': 'BetterKronofogdenAuction/1.0 (Swedish auction pickup map)' },
      redirect: 'manual', signal: AbortSignal.timeout(8_000), // Workers reject 'error'.
    })
    if (!response.ok) {
      backoff = retryDelay(response.headers.get('Retry-After'), now)
      throw new Error('Geocoding request failed')
    }
    const results: unknown = await response.json()
    if (!Array.isArray(results)) throw new Error('Invalid geocoding response')
    const result = results[0]
    const point = result && typeof result.lat === 'string' && typeof result.lon === 'string'
      && result.lat.trim() && result.lon.trim() ? { lat: Number(result.lat), lng: Number(result.lon) } : null
    if (result && !validPoint(point)) throw new Error('Invalid geocoding coordinates')
    const precise = point && (result.place_rank === undefined || result.place_rank >= 26) ? point : null
    await db.batch([
      db.prepare('UPDATE pickup_places SET geocode_status = ?, lat = ?, lng = ? WHERE id = ?')
        .bind(precise ? 'located' : 'missing', precise?.lat ?? null, precise?.lng ?? null, place.id),
      db.prepare('UPDATE geocode_state SET failures = 0 WHERE id = 1'),
    ])
  } catch {
    const delay = Math.max(backoff, Math.min(24 * 60, 2 ** Math.min(slot.failures + 1, 11)) * MINUTE)
    await db.prepare('UPDATE geocode_state SET next_at = ?, failures = failures + 1 WHERE id = 1').bind(now + delay).run()
  }
}
