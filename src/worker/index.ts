import { Hono } from 'hono'
import { searchApi } from './api/search'
import { crawl } from './jobs/crawl'
import { syncLive } from './jobs/syncLive'
import { scrape, type Scrape } from './scraper/fetcher'

interface Env { DB: D1Database; LOCAL_SYNC?: string }

const app = new Hono<{ Bindings: Env }>()
app.route('/api', searchApi)

app.get('/api/status', async c => {
  const db = c.env.DB
  const [activeItems, sync, queuedDetails] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS count FROM items WHERE status = 'active'").first<number>('count'),
    db.prepare('SELECT * FROM sync_state ORDER BY source').all(),
    db.prepare("SELECT COUNT(*) AS count FROM jobs WHERE kind = 'detail' AND attempts = 0").first<number>('count'),
  ])
  return c.json({ activeItems, queuedDetails, sync: sync.results }, 200, { 'Cache-Control': 'no-store' })
})

let lastLocalRequestAt = 0
const pacedScrape: Scrape = async path => {
  const remaining = lastLocalRequestAt + 1_000 - Date.now()
  if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining))
  lastLocalRequestAt = Date.now()
  return scrape(path)
}

let localTick: Promise<void> | undefined
async function tick(env: Env, request: Scrape) {
  // Crawl still gets its tick if a live request or D1 write fails.
  try {
    await syncLive(env.DB, request)
  } finally {
    await crawl(env.DB, request)
  }
}

export default {
  fetch: app.fetch,
  scheduled: (_event, env) => scheduled(env),
} satisfies ExportedHandler<Env>

function scheduled(env: Env) {
  if (env.LOCAL_SYNC !== '1') return tick(env, scrape)
  localTick ??= tick(env, pacedScrape).finally(() => { localTick = undefined })
  return localTick
}

// Some Wrangler versions expose their native test trigger under a different URL.
app.post('/cdn-cgi/handler/scheduled', async c => {
  if (c.env.LOCAL_SYNC !== '1') return c.notFound()
  await scheduled(c.env)
  return c.body(null, 204)
})
