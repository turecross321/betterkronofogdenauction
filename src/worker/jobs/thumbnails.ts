import type { FetchThumbnail } from '../scraper/fetcher'
import { MINUTE } from './queue'

export const THUMBNAIL_ATTEMPTS = 3
export const THUMBNAIL_RETRY_DELAY = 60 * MINUTE

export function thumbnailUrlFor(stored: string | null, firstImage: string | null): string | null {
  return stored ?? firstImage?.replace(/\.jpg(?=\?|$)/, '_thumb.jpg') ?? null
}

// D1 accepts a blob as an array of bytes, which also works with the local SQLite binding.
export const blob = (bytes: Uint8Array) => Array.from(bytes)

// Fetch one missing thumbnail for an item that was stored before thumbnails were kept. Newest lots go first,
// because the source removes pictures of old lots over time. A lot is tried a few times, an hour apart.
export async function catchUpThumbnail(db: D1Database, load: FetchThumbnail, now: number): Promise<boolean> {
  const item = await db.prepare(`
    SELECT i.id, i.thumbnail_url AS thumbnailUrl,
      (SELECT url FROM item_images WHERE item_id = i.id AND position = 0) AS firstImage
    FROM items i
    WHERE NOT EXISTS (SELECT 1 FROM thumbnails WHERE item_id = i.id)
      AND (i.thumbnail_url IS NOT NULL OR EXISTS (SELECT 1 FROM item_images WHERE item_id = i.id))
      AND NOT EXISTS (
        SELECT 1 FROM thumbnail_misses m
        WHERE m.item_id = i.id AND (m.attempts >= ?1 OR m.last_attempt_at > ?2)
      )
    ORDER BY i.id DESC LIMIT 1
  `).bind(THUMBNAIL_ATTEMPTS, now - THUMBNAIL_RETRY_DELAY).first<{
    id: number; thumbnailUrl: string | null; firstImage: string | null
  }>()
  if (!item) return false
  const url = thumbnailUrlFor(item.thumbnailUrl, item.firstImage)
  const bytes = url ? await load(url) : null
  if (!bytes) {
    await db.prepare(`
      INSERT INTO thumbnail_misses(item_id, attempts, last_attempt_at) VALUES (?1, 1, ?2)
      ON CONFLICT(item_id) DO UPDATE SET attempts = attempts + 1, last_attempt_at = excluded.last_attempt_at
    `).bind(item.id, now).run()
    return true
  }
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO thumbnails(item_id, content_type, data) VALUES (?, 'image/jpeg', ?)")
      .bind(item.id, blob(bytes)),
    db.prepare('UPDATE items SET thumbnail_url = COALESCE(thumbnail_url, ?) WHERE id = ?').bind(url, item.id),
    db.prepare('DELETE FROM thumbnail_misses WHERE item_id = ?').bind(item.id),
  ])
  return true
}
