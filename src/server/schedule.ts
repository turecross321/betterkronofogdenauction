import { setTimeout as delay } from 'node:timers/promises'
import type { Env } from '../worker/environment'
import { tick } from '../worker/index'
import { crawl } from '../worker/jobs/crawl'
import { MINUTE } from '../worker/jobs/queue'
import { fetchSource, fetchThumbnail, ORIGIN, type Scrape } from '../worker/scraper/fetcher'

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
      try { if (await due.bind(now).first()) await crawl(env.DB, request, Date.now, url => fetchThumbnail(url, AbortSignal.any([signal, AbortSignal.timeout(8_000)]))) }
      catch (error) { console.error('Crawl catch-up failed', error) }
    }
    await delay(Math.max(0, Math.min(nextTick - Date.now(), catchUpInterval)), undefined, { signal }).catch(error => {
      if (!signal.aborted) throw error
    })
  }
}
