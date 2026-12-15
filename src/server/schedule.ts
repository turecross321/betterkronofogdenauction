import { setTimeout as delay } from 'node:timers/promises'
import type { Env } from '../worker/environment'
import { tick } from '../worker/index'
import { crawl } from '../worker/jobs/crawl'
import { MINUTE } from '../worker/jobs/queue'
import { fetchImage, fetchSource, fetchThumbnail, ORIGIN, type Scrape } from '../worker/scraper/fetcher'
import { THUMBNAIL_ATTEMPTS, THUMBNAIL_RETRY_DELAY } from '../worker/jobs/thumbnails'

const catchUpInterval = 10_000

export async function schedule(env: Env, external: boolean, backup: () => void, signal: AbortSignal) {
  let lastRequest = -Infinity
  const request: Scrape = async path => {
    while (performance.now() < lastRequest + 1000) {
      await delay(Math.ceil(lastRequest + 1000 - performance.now()), undefined, { signal })
    }
    signal.throwIfAborted()
    lastRequest = performance.now()
    const response = await fetchSource(path, ORIGIN, AbortSignal.any([signal, AbortSignal.timeout(8_000)]))
    const receivedAt = Date.now()
    return { text: await response.text(), receivedAt }
  }
  let nextTick = Date.now()
  let backedUpDay = ''
  const due = env.DB.prepare('SELECT 1 FROM jobs WHERE run_at <= ?1 AND (lease_until IS NULL OR lease_until <= ?1) LIMIT 1')
  const pendingImages = env.DB.prepare(`
    SELECT 1 FROM item_images
    WHERE downloaded = 0 AND attempts < ?1 AND (last_attempt_at IS NULL OR last_attempt_at <= ?2) LIMIT 1
  `)
  while (!signal.aborted) {
    const now = Date.now()
    if (now >= nextTick) {
      nextTick = now + MINUTE
      const day = new Date(now).toISOString().slice(0, 10)
      if (day !== backedUpDay) {
        try {
          backup()
          backedUpDay = day
        } catch (error) {
          console.error('SQLite backup failed', error)
        }
      }
      try { await tick(env, request, now, { allJobs: true, external }) }
      catch (error) { console.error('Scheduled jobs failed', error) }
    } else if (external) {
      try {
        const timeout = () => AbortSignal.any([signal, AbortSignal.timeout(8_000)])
        for (let step = 0; step < 20 && Date.now() < nextTick && !signal.aborted; step++) {
          const checkAt = Date.now()
          const hasDue = await due.bind(checkAt).first()
          const hasMedia = !hasDue && env.IMAGES && await pendingImages.bind(THUMBNAIL_ATTEMPTS, checkAt - THUMBNAIL_RETRY_DELAY).first()
          if (!hasDue && !hasMedia) break
          await crawl(env.DB, request, Date.now, url => fetchThumbnail(url, timeout()), env.IMAGES, url => fetchImage(url, timeout()))
        }
      } catch (error) { console.error('Crawl catch-up failed', error instanceof Error ? error.message : '') }
    }
    await delay(Math.max(0, Math.min(nextTick - Date.now(), catchUpInterval)), undefined, { signal }).catch(error => {
      if (!signal.aborted) throw error
    })
  }
}
