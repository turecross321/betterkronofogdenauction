import { auctionCode, imageBase, plainText } from './html.ts'

export const PAGE_SIZE = 48

export interface ObjectCard {
  id: number
  auctionId: string
  lotNumber: number
  itemNumber: string
  title: string
  address: string | null
  thumbnails: string[]
}

export interface CategoryOption {
  id: string
  name: string
  parentId: string | null
  count: number
}

export interface CountyOption {
  id: string
  name: string
  count: number
}

export interface ObjectList {
  page: number
  pageCount: number
  total: number
  categoryId: string | null
  countyId: string | null
  categories: CategoryOption[]
  counties: CountyOption[]
  cards: ObjectCard[]
}

const cardStart = /<div id="(\d+)" class="obj_thumbnail\b[^>]*>/g
const cardLink = new RegExp(`<a class="obj_link" href="w\\.object\\?inC=KFM(?:&amp;|&)inA=(${auctionCode})(?:&amp;|&)inO=(\\d+)"`, 'i')
const thumbnail = new RegExp(`${imageBase}${auctionCode}/\\d+_\\d+_thumb\\.jpg(?:\\?\\d+)?`, 'g')

export function parseObjectList(html: string, readFilters = true): ObjectList {
  const page = Number(/id="inPageNo"[^>]*value="(\d+)"/.exec(html)?.[1])
  const selected = /id="inCategoryId"[^>]*value="(\d*)"/.exec(html)
  if (!Number.isSafeInteger(page) || page < 1 || !selected) throw new Error('Missing object list form')
  const categoryId = selected[1] || null
  const firstCard = html.search(cardStart)
  const toolbar = firstCard < 0 ? html : html.slice(0, firstCard)
  const categories: CategoryOption[] = []
  let total = -1
  let parentId: string | null = null
  const options = /<li class="dropdown-data\b([^>]*)>\s*<a href="javascript:SelectCategory\('(\d*)'\)"[^>]*>\s*<span[^>]*><small>(\d+)<\/small><\/span>([^]*?)<\/a>/g
  for (const [, attributes, id, count, label] of toolbar.matchAll(options)) {
    if (id === selected[1]) total = Number(count)
    if (readFilters && id) {
      const root = attributes.includes('margin-left:0px') || parentId === null
      categories.push({ id, name: plainText(label), parentId: root ? null : parentId, count: Number(count) })
      if (root) parentId = id
    }
  }
  const counties: CountyOption[] = []
  let countyId: string | null = null
  const countyOptions = /<input type="checkbox" class="inSite" value="([A-Z]+)"([^>]*)>([^<]*)<span[^>]*>\s*(\d+)\s*<\/span>/g
  for (const [, id, attributes, label, count] of toolbar.matchAll(countyOptions)) {
    if (/\schecked\b/.test(attributes)) countyId = id
    if (readFilters) counties.push({ id, name: plainText(label), count: Number(count) })
  }

  const cards: ObjectCard[] = []
  const ids = new Set<number>()
  const chunks = html.split(cardStart)
  for (let i = 1; i < chunks.length; i += 2) {
    const id = Number(chunks[i])
    const block = chunks[i + 1]
    const link = cardLink.exec(block)
    const heading = /class="obj_txt_inner"[^>]*>\s*<span[^>]*>[^<]*<\/span>\s*<span[^>]*>([^<]*)<\/span>([^]*?)<br\s*\/?\s*>/i.exec(block)
    const title = heading && plainText(heading[2])
    if (!link || !title || ids.has(id)) throw new Error('Malformed or duplicate object card')
    ids.add(id)
    const address = /glyphicon-map-marker[^>]*><\/span>([^]*?)<\/small>/i.exec(block)
    cards.push({
      id, auctionId: link[1], lotNumber: Number(link[2]), itemNumber: plainText(heading[1]).replace(/\.$/, ''),
      title, address: address ? plainText(address[1]) || null : null,
      thumbnails: [...new Set(block.match(thumbnail))],
    })
  }
  if (!Number.isSafeInteger(total) || total < 0) throw new Error('Missing object list count')
  return { page, pageCount: Math.max(1, Math.ceil(total / PAGE_SIZE)), total, categoryId, countyId, categories, counties, cards }
}

export function parseEndedObjectList(html: string, auctionId: string, pageNumber: number): ObjectList {
  // The card layout is shared with the live listing. Its bid block is ignored.
  const page = parseObjectList(html, false)
  const expected = Math.min(PAGE_SIZE, page.total - (pageNumber - 1) * PAGE_SIZE)
  if (page.page !== pageNumber || page.categoryId || page.countyId || page.cards.length !== expected
    || page.cards.some(card => card.auctionId !== auctionId || !card.itemNumber || card.lotNumber < 1)) {
    throw new Error(`Unexpected ended list for ${auctionId} page ${pageNumber} (${page.cards.length}/${expected} cards)`)
  }
  for (const card of page.cards) {
    const imagePath = `/aukpic/kfm/${auctionId}/${card.id}_`
    card.thumbnails = card.thumbnails.filter(url => new URL(url).pathname.startsWith(imagePath))
  }
  return page
}
