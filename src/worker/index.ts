import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { accountPrivacyApi, authApi, expireAccounts, session, validOrigin, type App } from './api/auth'
import { personalizedPath, publicTraffic, securityHeaders } from './api/publicTraffic'
import { favoriteApi } from './api/favorites'
import { searchApi } from './api/search'
import { searchesApi } from './api/searches'
import { valuationApi } from './api/valuation'
import { isLocal, isLoopback, type Env } from './environment'
import { runAlerts } from './jobs/alerts'
import { crawl } from './jobs/crawl'
import { runDealAlerts } from './jobs/dealAlerts'
import { runDigest } from './jobs/digest'
import { runFavoriteAlerts } from './jobs/favoriteAlerts'
import { runGeocoding } from './jobs/geocode'
import { MINUTE } from './jobs/queue'
import { syncLive } from './jobs/syncLive'
import { runValuations } from './jobs/valuate'
import { fetchImage, fetchThumbnail, scrape, type Scrape } from './scraper/fetcher'
import { sharePage } from './sharePage'

const app = new Hono<App>()
app.use('*', async (c, next) => {
  await next()
  for (const [key, value] of Object.entries(securityHeaders)) c.header(key, value)
  if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store')
})
app.use('*', async (c, next) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && !validOrigin(c.env, c.req.raw)) {
    return c.json({ error: 'invalid_origin' }, 403, { 'Cache-Control': 'no-store' })
  }
  await next()
})
app.use('/api/*', publicTraffic)
app.use('/api/*', async (c, next) => {
  const { pathname } = new URL(c.req.url)
  const authRoute = pathname.startsWith('/api/auth/')
  const accountRoute = pathname.startsWith('/api/account/')
  const requiresAccount = accountRoute
  const personalized = personalizedPath(pathname)
  if (requiresAccount || personalized) {
    const account = await session(c)
    if (!account && requiresAccount) return c.json({ error: 'sign_in_required' }, 401, { 'Cache-Control': 'no-store' })
    c.set('account', account)
  }
  await next()
  if (accountRoute || authRoute || (personalized && c.req.header('Cookie'))) c.header('Cache-Control', 'no-store')
})
app.use('/api/auth/*', bodyLimit({ maxSize: 4096 }))
app.use('/api/account/*', bodyLimit({ maxSize: 4096 }))

app.route('/api/auth', authApi)
app.route('/api/account', searchesApi)
app.route('/api/account', favoriteApi)
app.route('/api/account', valuationApi)
app.route('/api/account', accountPrivacyApi)
app.route('/api', searchApi)

app.get('/api/status', async c => {
  const db = c.env.DB
  const [activeItems, sync, queuedDetails, queuedOutcomes, pendingImages] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS count FROM items WHERE status = 'active'").first<number>('count'),
    db.prepare('SELECT source, last_success_at, consecutive_failures FROM sync_state ORDER BY source').all(),
    db.prepare("SELECT COUNT(*) AS count FROM jobs WHERE kind = 'detail' AND attempts = 0").first<number>('count'),
    db.prepare("SELECT COUNT(*) AS count FROM jobs WHERE kind = 'outcome'").first<number>('count'),
    c.env.IMAGES
      ? db.prepare('SELECT COUNT(*) AS count FROM item_images WHERE downloaded = 0 AND attempts < 3').first<number>('count')
      : Promise.resolve(0),
  ])
  return c.json({ activeItems, queuedDetails, queuedOutcomes, pendingImages, sync: sync.results }, 200, { 'Cache-Control': 'no-store' })
})

let lastLocalRequestAt = 0
const pacedScrape: Scrape = async path => {
  const remaining = lastLocalRequestAt + 1_000 - Date.now()
  if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining))
  lastLocalRequestAt = Date.now()
  return scrape(path)
}

let localTick: Promise<void> | undefined
// Crawling gets three turns in eight, so a new round's lots appear within hours.
const backgroundJobs = ['crawl', 'searches', 'digest', 'crawl', 'valuation', 'geocode', 'crawl', 'deals'] as const

export async function tick(
  env: Env, request: Scrape, scheduledAt: number,
  { allJobs = isLocal(env), external = !isLocal(env) || env.LOCAL_NO_SCRAPE !== '1' } = {},
) {
  // Keep the live bids and favourite mail on every tick. On the Worker, spread
  // the other bounded jobs across separate invocations to limit subrequests.
  const job = allJobs ? null : backgroundJobs[Math.floor(scheduledAt / MINUTE) % backgroundJobs.length]
  if (job === null || job === 'geocode') {
    try { await expireAccounts(env.DB, scheduledAt) }
    catch { console.error('Account expiry cleanup failed') }
  }
  if (external) {
    try { await syncLive(env.DB, request) }
    catch (error) { console.error('Live sync failed', error instanceof Error ? error.message : '') }
  }
  try {
    await runFavoriteAlerts(env)
  } catch (error) {
    console.error('Favourite alert job failed', error instanceof Error ? error.message : '')
  }
  try {
    if (job === null || job === 'deals') await runDealAlerts(env)
  } catch (error) {
    console.error('Under-value alert job failed', error instanceof Error ? error.message : '')
  }
  try {
    if (job === null || job === 'searches') await runAlerts(env)
  } catch (error) {
    console.error('Alert job failed', error instanceof Error ? error.message : '')
  }
  try {
    if (job === null || job === 'digest') await runDigest(env)
  } catch (error) {
    console.error('Digest job failed', error instanceof Error ? error.message : '')
  }
  try {
    if (external && (job === null || job === 'crawl')) await crawl(env.DB, request, Date.now, fetchThumbnail, env.IMAGES, fetchImage)
  } finally {
    try { if (job === null || job === 'geocode') await runGeocoding(env.DB, external) }
    catch (error) { console.error('Pickup geocoding job failed', error instanceof Error ? error.message : '') }
    if (job === null || job === 'valuation') await runValuations(env, external)
  }
}

export default {
  fetch: (request: Request, env: Env, context?: ExecutionContext) => new URL(request.url).pathname === '/' && ['GET', 'HEAD'].includes(request.method)
    ? sharePage(request, env) : app.fetch(request, env, context),
  scheduled: (event, env) => scheduled(env, event.scheduledTime),
} satisfies ExportedHandler<Env>

function scheduled(env: Env, at = Date.now()) {
  if (!isLocal(env)) return tick(env, scrape, at)
  localTick ??= tick(env, pacedScrape, at).finally(() => { localTick = undefined })
  return localTick
}

// Some Wrangler versions expose their native test trigger under a different URL.
app.post('/cdn-cgi/handler/scheduled', async c => {
  if (!isLocal(c.env) || !isLoopback(new URL(c.req.url))) return c.notFound()
  await scheduled(c.env)
  return c.body(null, 204)
})
