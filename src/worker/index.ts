import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { authApi, session, validOrigin, type App } from './api/auth'
import { searchApi } from './api/search'
import { searchesApi } from './api/searches'
import { valuationApi } from './api/valuation'
import { isLocal, isLoopback, type Env } from './environment'
import { runAlerts } from './jobs/alerts'
import { crawl } from './jobs/crawl'
import { runDealAlerts } from './jobs/dealAlerts'
import { syncLive } from './jobs/syncLive'
import { runValuations } from './jobs/valuate'
import { scrape, type Scrape } from './scraper/fetcher'

const app = new Hono<App>()
app.use('*', async (c, next) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && !validOrigin(c.env, c.req.raw)) {
    return c.json({ error: 'invalid_origin' }, 403, { 'Cache-Control': 'no-store' })
  }
  await next()
})
app.use('/api/*', async (c, next) => {
  const { pathname } = new URL(c.req.url)
  const authRoute = pathname.startsWith('/api/auth/')
  const accountRoute = pathname.startsWith('/api/account/')
  const requiresAccount = !authRoute && (accountRoute || !isLocal(c.env))
  const personalized = pathname === '/api/items' || pathname === '/api/deals' || /^\/api\/items\/\d+$/.test(pathname)
  if (requiresAccount || personalized) {
    const account = await session(c)
    if (!account && requiresAccount) return c.json({ error: 'sign_in_required' }, 401, { 'Cache-Control': 'no-store' })
    c.set('account', account)
  }
  await next()
  if (accountRoute || authRoute || !isLocal(c.env)) c.header('Cache-Control', 'no-store')
})
app.use('/api/auth/*', bodyLimit({ maxSize: 4096 }))
app.use('/api/account/*', bodyLimit({ maxSize: 4096 }))

app.route('/api/auth', authApi)
app.route('/api/account', searchesApi)
app.route('/api/account', valuationApi)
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
  const external = !isLocal(env) || env.LOCAL_NO_SCRAPE !== '1'
  if (external) {
    try { await syncLive(env.DB, request) }
    catch (error) { console.error('Live sync failed', error instanceof Error ? error.message : '') }
  }
  try {
    await runDealAlerts(env)
  } catch (error) {
    console.error('Under-value alert job failed', error instanceof Error ? error.message : '')
  }
  try {
    await runAlerts(env)
  } catch (error) {
    console.error('Alert job failed', error instanceof Error ? error.message : '')
  }
  try {
    if (external) await crawl(env.DB, request)
  } finally {
    await runValuations(env, external)
  }
}

export default {
  fetch: app.fetch,
  scheduled: (_event, env) => scheduled(env),
} satisfies ExportedHandler<Env>

function scheduled(env: Env) {
  if (!isLocal(env)) return tick(env, scrape)
  localTick ??= tick(env, pacedScrape).finally(() => { localTick = undefined })
  return localTick
}

// Some Wrangler versions expose their native test trigger under a different URL.
app.post('/cdn-cgi/handler/scheduled', async c => {
  if (!isLocal(c.env) || !isLoopback(new URL(c.req.url))) return c.notFound()
  await scheduled(c.env)
  return c.body(null, 204)
})
