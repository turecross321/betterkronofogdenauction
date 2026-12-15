import { once } from 'node:events'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { publicOrigin, type Env } from '../worker/environment'
import worker from '../worker/index'
import { staticAssets } from './assets'
import { dailyBackup } from './backup'
import { bindDatabase, openDatabase } from './database'
import { httpServer } from './http'
import { fileImageStore } from './images'
import { migrate } from './migrations'
import { schedule } from './schedule'
import { gmailSocket } from './smtp'
import { publicCache, rateLimiter } from './traffic'

process.umask(0o077)
const {
  PUBLIC_URL, GMAIL_USER, GMAIL_APP_PASSWORD, TURNSTILE_SITE_KEY, TURNSTILE_SECRET_KEY, TRADERA_APP_ID, TRADERA_APP_KEY,
  CONTACT_EMAIL, INVITED_EMAILS, MAX_ACCOUNTS,
  DATA_DIR = 'data', PORT = '8787', HOST = '127.0.0.1', PI_NO_SCRAPE, TRUST_CLOUDFLARED,
} = process.env
const directory = resolve(DATA_DIR)
const port = Number(PORT)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT')
const assets = staticAssets(resolve('dist'))
mkdirSync(directory, { recursive: true, mode: 0o700 })
const sqlite = openDatabase(join(directory, 'auction.sqlite'))
migrate(sqlite, resolve('migrations'))
const env: Env = {
  PUBLIC_URL, GMAIL_USER, GMAIL_APP_PASSWORD, TURNSTILE_SITE_KEY, TURNSTILE_SECRET_KEY, TRADERA_APP_ID, TRADERA_APP_KEY,
  CONTACT_EMAIL, INVITED_EMAILS, MAX_ACCOUNTS,
  DB: bindDatabase(sqlite),
  ASSETS: assets,
  IMAGES: fileImageStore(join(directory, 'images')),
  SMTP_CONNECT: gmailSocket,
  PUBLIC_RATE_LIMIT: rateLimiter(30, 60_000),
  LOGIN_RATE_LIMIT: rateLimiter(8, 60_000),
  PUBLIC_CACHE: publicCache(),
}
const origin = publicOrigin(env)
if (!origin) throw new Error('PUBLIC_URL must be an HTTPS origin')
const background = new Set<Promise<unknown>>()
const context = {
  waitUntil(promise) {
    const task = Promise.resolve(promise).catch(error => console.error('Background request task failed', error))
      .finally(() => background.delete(task))
    background.add(task)
  },
  passThroughOnException() {},
  props: {},
} satisfies Pick<ExecutionContext, 'waitUntil' | 'passThroughOnException' | 'props'>
const http = httpServer(origin, request => {
  const { pathname } = new URL(request.url)
  if (pathname === '/' || pathname === '/api' || pathname.startsWith('/api/')) {
    return worker.fetch(request, env, context as ExecutionContext)
  }
  return assets.fetch(request)
}, TRUST_CLOUDFLARED === '1')
http.server.listen(port, HOST)
await once(http.server, 'listening')
console.info(`Auction server listening on ${HOST}:${port}`)

const stop = new AbortController()
const jobs = schedule(env, PI_NO_SCRAPE !== '1', () => dailyBackup(sqlite, join(directory, 'backups')), stop.signal)
void jobs.catch(error => {
  console.error('Scheduler stopped', error)
  process.exitCode = 1
  void shutdown()
})
async function shutdown() {
  if (stop.signal.aborted) return
  stop.abort()
  const deadline = setTimeout(() => {
    console.error('Shutdown deadline exceeded')
    process.exit(1)
  }, 50_000)
  try {
    const [closed] = await Promise.allSettled([http.close(), jobs])
    if (closed.status === 'rejected') throw closed.reason
    await Promise.all(background)
    sqlite.close()
  } catch (error) {
    console.error('Shutdown failed', error)
    process.exitCode = 1
  } finally {
    clearTimeout(deadline)
  }
}
process.once('SIGINT', () => void shutdown())
process.once('SIGTERM', () => void shutdown())
