import { mkdir, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { normalizeSearchText } from '../src/shared/searchText.ts'
import { parseAuctionList, type AuctionCatalogue } from '../src/worker/scraper/auctionList.ts'
import { auctionPath, IMAGE_ORIGIN, objectPath } from '../src/worker/scraper/fetcher.ts'
import { parseObjectDetail } from '../src/worker/scraper/objectDetail.ts'
import { stockholmTime } from '../src/shared/stockholm.ts'
import { parseEndedObjectList } from '../src/worker/scraper/objectList.ts'
import { createBackfillSource, FIXTURE_DETAIL_LOT, FIXTURE_ROUND, writeAtomically } from './backfillSource.ts'
import { auctionSql, itemSql, readExportedAuction } from './backfillSql.ts'
import { parseEndResultPath, parseEndResultPdf } from './endResult.ts'

type Source = Awaited<ReturnType<typeof createBackfillSource>>

function roundTime(title: string): number | null {
  const date = /\b(\d{4})-(\d{2})-(\d{2}) ([01]\d|2[0-3]):([0-5]\d)\b/.exec(title)
  return date ? stockholmTime(Number(date[1]), Number(date[2]), Number(date[3]), `${date[4]}:${date[5]}`) : null
}

function parseThumbnail(bytes: Buffer): Buffer {
  // Keep the hex blob plus its INSERT below D1's SQL statement size limit.
  if (bytes.length < 4 || bytes.length > 40 * 1024 || bytes[0] !== 0xff || bytes[1] !== 0xd8
    || bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) {
    throw new Error('Invalid or oversized JPEG thumbnail')
  }
  return bytes
}

async function backfillRound(source: Source, out: string, auction: AuctionCatalogue, offline: boolean): Promise<boolean> {
  const { id } = auction
  const seen = Date.now()
  const endsAt = roundTime(auction.title)
  const readPage = (page: number) => source.cached(
    auctionPath('w.ObjectList', { inC: 'KFM', inA: id, inPageNo: page }),
    bytes => {
      const parsed = parseEndedObjectList(bytes.toString('utf8'), id, page)
      if (parsed.total !== auction.itemCount) {
        throw new Error(`Catalogue count ${auction.itemCount} differs from list count ${parsed.total}`)
      }
      return parsed
    },
  )
  const first = await readPage(1)
  const cards = first.cards
  for (let page = 2; page <= first.pageCount; page++) cards.push(...(await readPage(page)).cards)
  const lots = new Set(cards.map(card => card.lotNumber))
  if (lots.size !== cards.length || new Set(cards.map(card => card.id)).size !== cards.length) {
    throw new Error('Duplicate items across ended list pages')
  }

  let failures = 0
  async function attempt<T>(label: string, load: () => Promise<T>): Promise<T | null> {
    try {
      return await load()
    } catch (error) {
      failures++
      console.warn(`${id} ${label}: ${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }

  const pdfEndpoint = auctionPath('w.ObjectList_EndResult_PDF', { inC: 'KFM', inA: id, inSiteLang: '' })
  const prices = await attempt('PDF', () => source.cached(pdfEndpoint, parseEndResultPdf, undefined, async () => {
    const redirect = await source.download(pdfEndpoint)
    return source.download(parseEndResultPath(redirect.toString('utf8')))
  }))

  const statements = [auctionSql(auction, seen)]
  let priced = 0
  let descriptions = 0
  let thumbnails = 0
  for (const card of cards) {
    const lot = card.lotNumber
    const price = prices?.get(lot)
    if (price) priced++
    if (price?.title && normalizeSearchText(price.title) !== normalizeSearchText(card.title)) {
      console.warn(`${id} lot ${lot}: PDF and list titles differ`)
    }
    const detail = offline && lot !== FIXTURE_DETAIL_LOT ? null : await attempt(`lot ${lot} detail`, () => source.cached(
      objectPath(id, lot), bytes => {
        const detail = parseObjectDetail(bytes.toString('utf8'), endsAt ?? seen)
        if (detail.id !== card.id || detail.auctionId !== id || detail.lotNumber !== lot) {
          throw new Error('Unexpected object detail identity')
        }
        return detail
      },
    ))
    const thumbnailUrl = card.thumbnails[0] ?? detail?.images[0]?.replace(/\.jpg(?=\?|$)/, '_thumb.jpg')
    const thumbnail = thumbnailUrl
      ? await attempt(`lot ${lot} thumbnail`, () => source.cached(thumbnailUrl, parseThumbnail, IMAGE_ORIGIN))
      : null
    if (thumbnailUrl && !card.thumbnails.length) card.thumbnails.push(thumbnailUrl)
    if (detail?.description) descriptions++
    if (thumbnail) thumbnails++
    statements.push(itemSql(card, detail, thumbnail, price?.price ?? null, endsAt, seen))
  }

  const unmatched = (prices?.size ?? 0) - priced
  if (unmatched) console.warn(`${id}: ${unmatched} PDF prices have no matching listed item`)
  const path = join(out, `${id}.sql`)
  await writeAtomically(path, statements.join('\n\n') + '\n')
  console.log(`${id}: ${cards.length} listed, ${prices ? `${priced} with a PDF price` : 'PDF unavailable'}, `
    + `${descriptions} descriptions, ${thumbnails} thumbnails → ${path}`)
  return failures === 0 && unmatched === 0
}

async function main(args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: {
    offline: { type: 'boolean' }, 'cache-only': { type: 'boolean' }, out: { type: 'string' },
  } })
  const offline = Boolean(values.offline)
  const cacheOnly = Boolean(values['cache-only'])
  if (offline && cacheOnly) throw new Error('Choose either --offline (fixtures) or --cache-only (saved live responses)')
  const root = join('.backfill', offline ? 'fixtures' : 'live')
  const exports = join(root, 'sql')
  const out = values.out ?? exports
  await mkdir(out, { recursive: true })
  const source = await createBackfillSource(join(root, 'cache'), cacheOnly ? 'cache-only' : offline ? 'fixtures' : 'live')
  let rounds: AuctionCatalogue[]
  if (cacheOnly) {
    // The live runner fetches the catalogue afresh. Its exported headers identify the saved rounds.
    const files = (await readdir(exports)).filter(name => name.endsWith('.sql')).sort()
    rounds = await Promise.all(files.map(async name => readExportedAuction(await readFile(join(exports, name), 'utf8'))))
  } else {
    const html = await source.download(auctionPath('w.AuctionList', { inC: 'KFM', inMode: 1 }))
    rounds = parseAuctionList(html.toString('utf8'))
      .filter(auction => auction.status === 'ended' && (!offline || auction.id === FIXTURE_ROUND))
  }
  if (!rounds.length) throw new Error('No ended rounds found')
  if (offline) console.log('Offline fixtures cover one ended round and one detail page. Thumbnails use a test JPEG.')
  for (const auction of rounds) {
    try {
      if (!await backfillRound(source, out, auction, offline)) process.exitCode = 1
    } catch (error) {
      console.error(`${auction.id}: list or export failed (${auction.itemCount} expected items), ${error}`)
      process.exitCode = 1
    }
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
