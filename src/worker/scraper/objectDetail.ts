import type { Bid, ItemEvent, ItemOutcome } from '../../shared/types'
import { stockholmDay, stockholmTime } from '../../shared/stockholm.ts'
import { auctionCode, decodeEntities, imageBase, plainText } from './html.ts'

const months = 'januari februari mars april maj juni juli augusti september oktober november december'.split(' ')
const weekdays = 'söndagen måndagen tisdagen onsdagen torsdagen fredagen lördagen'.split(' ')

export function inferYear(month: number, day: number, reference: number, weekday?: number): number | null {
  const year = Number(stockholmDay(reference).slice(0, 4))
  const matches = [year - 1, year, year + 1].map(candidate => new Date(Date.UTC(candidate, month - 1, day)))
    .filter(date => date.getUTCMonth() === month - 1 && date.getUTCDate() === day
      && Math.abs(+date - reference) <= 183 * 86_400_000 && (weekday === undefined || date.getUTCDay() === weekday))
  const closest = (dates: Date[]) => dates.sort((a, b) => Math.abs(+a - reference) - Math.abs(+b - reference))[0]
  return closest(matches)?.getUTCFullYear() ?? null
}

export function eventAddress(place: string) {
  return place.split(/\.(?=\s*[A-ZÅÄÖ]|\s*$)/u, 1)[0].trim() || null
}

export function parseItemEvent(html: string, reference: number): ItemEvent {
  return parseEventText(plainText(html), reference)
}

export function parseEventText(text: string, reference: number): ItemEvent {
  const match = /^Sker\s+(?:([a-zåäö]+)\s+den\s+|den\s+)?(\d{1,2})\s+([a-zåäö]+)(?:\s+(\d{4}))?\s+mellan\s+([01]\d|2[0-3]):([0-5]\d)\s+och\s+([01]\d|2[0-3]):([0-5]\d)\s+på\s+(.+)/i.exec(text)
  if (!match) {
    const place = /^Sker på (?!Ingen (?:utlämning|visning)\b)(.+)/i.exec(text)?.[1]
    return { text, address: place ? eventAddress(place) : null, startsAt: null, endsAt: null }
  }
  const [, weekday, dayText, monthText, explicitYear, h1, m1, h2, m2, place] = match
  const month = months.indexOf(monthText.toLowerCase()) + 1
  const day = Number(dayText)
  const weekdayIndex = weekday ? weekdays.indexOf(weekday.toLowerCase()) : undefined
  const year = explicitYear ? Number(explicitYear) : inferYear(month, day, reference, weekdayIndex)
  const address = eventAddress(place)
  const empty = { text, address, startsAt: null, endsAt: null }
  if (!year || year < 1900 || !month) return empty
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCDate() !== day || (weekdayIndex !== undefined && date.getUTCDay() !== weekdayIndex)) return empty
  const startsAt = stockholmTime(year, month, day, h1 + ':' + m1)
  const endsAt = stockholmTime(year, month, day, h2 + ':' + m2)
  return startsAt !== null && endsAt !== null && endsAt > startsAt ? { text, address, startsAt, endsAt } : empty
}

export interface ObjectDetail {
  id: number
  auctionId: string
  lotNumber: number
  title: string
  outcome: ItemOutcome
  finalPrice: number | null
  description: string | null
  images: string[]
  categories: { id: string; name: string }[]
  viewing: ItemEvent | null
  pickup: ItemEvent | null
  fees: string | null
  shippingNote: string | null
  shippingOffered: boolean | null
}

const detailImage = new RegExp(`${imageBase}(${auctionCode})/(\\d+)_\\d+\\.jpg(?:\\?\\d+)?`, 'g')
const detailLink = new RegExp(`w2\\.ics\\?inC=KFM(?:&amp;|&)inA=(${auctionCode})(?:&amp;|&)inO=(\\d+)`, 'i')
const bidLink = new RegExp(`AddBid\\('(${auctionCode})','(\\d+)'\\)`)
const endedDetailLink = new RegExp(`data-pin-url="https://KFM\\.auction2000\\.se/auk/w\\.object\\?inC=KFM(?:&amp;|&)inA=(${auctionCode})(?:&amp;|&)inO=(\\d+)"`, 'i')

function parseOutcome(html: string, id: number, bids: Bid[]): { outcome: ItemOutcome; finalPrice: number | null } {
  // The lot-specific heading also occurs without bid_font. Strip rs_skip decoy spans before reading status and hammer price.
  const block = new RegExp(`<h3\\b[^>]*\\bclass="(?:[^"]*\\s)?bid_txt_${id}(?:\\s[^"]*)?"[^>]*>([^]*?)<\\/h3>`, 'i').exec(html)?.[1]
  if (block) {
    const clean = plainText(block.replace(/<span\b[^>]*\brs_skip\b[^>]*>[^]*?<\/span>/gi, ' '))
    const lower = clean.toLowerCase()
    if (lower.startsWith('klubbslag')) {
      const match = /([\d ]+)\s*SEK\b/i.exec(clean)
      const parsed = match ? Number(match[1].replaceAll(' ', '')) : 0
      const highestBid = bids.reduce((max, bid) => Math.max(max, bid.amount), 0)
      const finalPrice = parsed > 0 ? parsed : highestBid > 0 ? highestBid : null
      return { outcome: 'sold', finalPrice }
    }
    if (lower.startsWith('återropad')) return { outcome: 'unsold', finalPrice: null }
    return { outcome: 'unknown', finalPrice: null }
  }
  const heading = new RegExp(`<h3\\b[^>]*\\bclass="(?:[^"]*\\s)?bid_txt_${id}(?:\\s[^"]*)?"[^>]*>\\s*(?:<span\\b[^>]*>)?([^<]*)`, 'i')
  const status = decodeEntities(heading.exec(html)?.[1] ?? '').trim().toLowerCase()
  if (status === 'klubbslag') {
    const highestBid = bids.reduce((max, bid) => Math.max(max, bid.amount), 0)
    return { outcome: 'sold', finalPrice: highestBid > 0 ? highestBid : null }
  }
  if (status === 'återropad') return { outcome: 'unsold', finalPrice: null }
  return { outcome: 'unknown', finalPrice: null }
}

const weekdayNames = 'söndag måndag tisdag onsdag torsdag fredag lördag'.split(' ')

// The bid table gives a date, "Idag", "Igår" or a weekday within the past week, all in Swedish time.
function bidTime(text: string, receivedAt: number): number | null {
  const match = /^(\d{4}-\d\d-\d\d|\p{L}+(?: \p{L}+)?) ([01]\d|2[0-3]):([0-5]\d)$/u.exec(text)
  if (!match) return null
  const [, label, hours, minutes] = match
  let day = label
  if (!/^\d/.test(label)) {
    const name = label.toLowerCase().replace(' ', '')
    const today = new Date(stockholmDay(receivedAt))
    const weekday = weekdayNames.indexOf(name)
    const age = name === 'idag' ? 0 : name === 'igår' ? 1 : weekday < 0 ? null : (today.getUTCDay() - weekday + 7) % 7 || 7
    if (age === null) return null
    day = new Date(+today - age * 86_400_000).toISOString().slice(0, 10)
  }
  const [year, month, date] = day.split('-').map(Number)
  // A time repeated or skipped by a clock change is read as winter time.
  return stockholmTime(year, month, date, hours + ':' + minutes) ?? Date.UTC(year, month - 1, date, Number(hours) - 1, Number(minutes))
}

export function parseBids(html: string, receivedAt: number): Bid[] {
  const table = /<h4\b[^>]*>Budgivning<\/h4>\s*(?:<small>)?\s*<table\b[^>]*>([^]*?)<\/table>/i.exec(html)?.[1] ?? ''
  return [...table.matchAll(/<tr>\s*<td\b[^>]*>([^]*?)<\/td>\s*<td\b[^>]*>([^]*?)<\/td>\s*<\/tr>/gi)].flatMap(([, price, time]) => {
    const amount = Number(/^([\d ]+) SEK$/.exec(plainText(price))?.[1].replaceAll(' ', ''))
    // The closing starting price row has no time and is left out.
    const at = bidTime(plainText(time), receivedAt)
    return amount > 0 && at !== null ? [{ at, amount }] : []
  })
}

export function parseObjectDetail(html: string, reference: number): ObjectDetail {
  const id = Number(/<div id="(\d+)" class="panel info_box"/.exec(html)?.[1])
  const lot = detailLink.exec(html) ?? bidLink.exec(html) ?? endedDetailLink.exec(html)
  const heading = /<h1[^>]*>\s*<span class="text-muted"[^>]*>[^<]*<\/span>([^]*?)<\/h1>/i.exec(html)
  const title = heading && plainText(heading[1])
  if (!id || !lot || !title) throw new Error('Missing object detail identity')

  const start = html.indexOf('<div style="margin-top:20px;">', heading.index)
  const panel = html.indexOf('<div class="panel"', start)
  const content = start >= 0 && panel > start ? html.slice(start, panel) : ''
  const description = [...content.matchAll(/<p\b[^>]*>([^]*?)<\/p>/gi)]
    .map(([, block]) => decodeEntities(block.replace(/\s+/g, ' ').replace(/<br\s*\/?\s*>/gi, '\n').replace(/<[^>]*>/g, ''))
      .split('\n').map(line => line.trim()).join('\n').trim()).filter(Boolean).join('\n\n') || null
  const shippingNote = description?.split('\n').find(line => /\bfrakt(?:as|möjlighet)?\b/i.test(line)) ?? null
  const shippingOffered = shippingNote && /(?:inte erbjuda frakt|ingen frakt|erbjuder inte frakt|frakt erbjuds inte|kan inte fraktas)/i.test(shippingNote)
    ? false : shippingNote && /(?:vi (?:kan erbjuda|erbjuder) frakt|frakt erbjuds|kan fraktas)/i.test(shippingNote) ? true : null
  const breadcrumb = /<ol class="breadcrumb">([^]*?)<\/ol>/.exec(html)?.[1] ?? ''
  const categories = [...breadcrumb.matchAll(/<a\b[^>]*href="[^"]*[?&]inCategoryId=(\d+)[^"]*"[^>]*>([^]*?)<\/a>/gi)]
    .map(([, categoryId, name]) => ({ id: categoryId, name: plainText(name) }))
  const sections = new Map([...html.matchAll(/<h3\b[^>]*>([^<]*)<\/h3>\s*<(p|div)\b[^>]*>([^]*?)<\/\2>/gi)]
    .map(([, label, , body]) => [plainText(label).toLowerCase(), body]))
  const viewing = sections.get('visning')
  const pickup = sections.get('utlämning')
  const fees = sections.get('avgifter')
  const images = [...new Set([...html.matchAll(detailImage)]
    .filter(([, auctionId, objectId]) => auctionId === lot[1] && Number(objectId) === id).map(([url]) => url))]
  const bids = parseBids(html, reference)
  const { outcome, finalPrice } = parseOutcome(html, id, bids)
  return {
    id, auctionId: lot[1], lotNumber: Number(lot[2]), title, description, images, categories,
    outcome, finalPrice,
    viewing: viewing ? parseItemEvent(viewing, reference) : null,
    pickup: pickup ? parseItemEvent(pickup, reference) : null,
    fees: fees ? plainText(fees) : null, shippingNote, shippingOffered,
  }
}
