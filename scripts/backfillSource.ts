import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fetchSource, IMAGE_ORIGIN, ORIGIN, scrapeUrl } from '../src/worker/scraper/fetcher.ts'

export const FIXTURE_ROUND = '20261109_1532'
export const FIXTURE_DETAIL_LOT = 2
const fixtures = new URL('../test/fixtures/', import.meta.url)
// The saved pages reference network images. Use a valid 1x1 JPEG for offline imports.
const fixtureThumbnail = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAP/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJgA/9k=',
  'base64',
)

async function fixtureResponse(url: URL): Promise<Buffer> {
  const params = url.searchParams
  let name: string | undefined
  if (url.pathname === '/auk/w.AuctionList') name = 'auction-list.html'
  if (params.get('inA') === FIXTURE_ROUND) {
    if (url.pathname === '/auk/w.ObjectList' && params.get('inPageNo') === '1') name = 'ended-object-list.html'
    if (url.pathname === '/auk/w.ObjectList_EndResult_PDF') name = 'end-result-redirect.html'
    if (url.pathname === '/auk/w.object' && params.get('inO') === String(FIXTURE_DETAIL_LOT)) name = 'ended-object-detail.html'
  }
  if (url.pathname === '/auktemp/SLUTPRISLISTA_SWEDISH_gXgCfgXhfX_gXgCffXk_fBhg.pdf') name = 'end-result.pdf'
  if (url.origin === IMAGE_ORIGIN && url.pathname.startsWith(`/aukpic/kfm/${FIXTURE_ROUND}/`)
    && url.pathname.endsWith('_thumb.jpg')) return fixtureThumbnail
  if (!name) throw new Error(`No offline fixture for ${url.pathname}`)
  return readFile(new URL(name, fixtures))
}

export async function writeAtomically(path: string, data: Buffer | string): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`
  await writeFile(temporary, data, { flag: 'wx' })
  await rename(temporary, path)
}

export async function createBackfillSource(cacheDir: string, mode: 'live' | 'fixtures' | 'cache-only') {
  if (mode !== 'cache-only') await mkdir(cacheDir, { recursive: true })
  let nextRequestAt = 0

  async function download(path: string, origin = ORIGIN): Promise<Buffer> {
    const url = scrapeUrl(path, origin)
    if (mode === 'fixtures') return fixtureResponse(url)
    if (mode === 'cache-only') throw new Error(`Network disabled for cache replay: ${url.href}`)
    const wait = nextRequestAt - performance.now()
    if (wait > 0) await delay(wait)
    nextRequestAt = performance.now() + 1_000
    const response = await fetchSource(url.href, origin)
    return Buffer.from(await response.arrayBuffer())
  }

  async function cached<T>(
    path: string, parse: (bytes: Buffer) => T | Promise<T>, origin = ORIGIN,
    load = () => download(path, origin),
  ): Promise<T> {
    const url = scrapeUrl(path, origin)
    const cachePath = join(cacheDir, createHash('sha256').update(url.href).digest('hex'))
    let existing: Buffer | undefined
    try {
      existing = await readFile(cachePath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    if (existing) {
      try {
        return await parse(existing)
      } catch (error) {
        if (mode === 'cache-only') throw error
        // Validate again on resume so a damaged cache entry can be repaired.
      }
    }
    if (mode === 'cache-only') throw new Error(`Missing cached response: ${url.href}`)
    const bytes = await load()
    const parsed = await parse(bytes)
    await writeAtomically(cachePath, bytes)
    return parsed
  }

  return { download, cached }
}
