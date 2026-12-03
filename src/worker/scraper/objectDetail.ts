import type { ItemEvent, ItemOutcome } from '../../shared/types'
import { auctionCode, decodeEntities, imageBase, plainText } from './html.ts'

const months = 'januari februari mars april maj juni juli augusti september oktober november december'.split(' ')
const weekdays = 'söndagen måndagen tisdagen onsdagen torsdagen fredagen lördagen'.split(' ')
const stockholm = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Stockholm', year: 'numeric', timeZoneName: 'longOffset',
})

export function inferYear(month: number, day: number, reference: number, weekday?: number): number | null {
  const year = Number(stockholm.formatToParts(reference).find(part => part.type === 'year')?.value)
  const matches = [year - 1, year, year + 1].map(candidate => new Date(Date.UTC(candidate, month - 1, day)))
    .filter(date => date.getUTCMonth() === month - 1 && date.getUTCDate() === day)
  const closest = (dates: Date[]) => dates.sort((a, b) => Math.abs(+a - reference) - Math.abs(+b - reference))[0]
  return (closest(matches.filter(date => date.getUTCDay() === weekday)) ?? closest(matches))?.getUTCFullYear() ?? null
}

export function stockholmTime(year: number, month: number, day: number, time: string): number {
  const [hours, minutes] = time.split(':').map(Number)
  const utc = Date.UTC(year, month - 1, day, hours, minutes)
  const offset = (at: number) => {
    const name = stockholm.formatToParts(at).find(part => part.type === 'timeZoneName')?.value ?? ''
    const match = /([+−-])(\d\d):(\d\d)/.exec(name)
    return match ? (match[1] === '+' ? 1 : -1) * (Number(match[2]) * 60 + Number(match[3])) * 60_000 : 0
  }
  return utc - offset(utc - offset(utc))
}

export function parseItemEvent(html: string, reference: number): ItemEvent {
  const text = plainText(html)
  const match = /(?:([a-zåäö]+)\s+den\s+)?(\d{1,2})\s+([a-zåäö]+)(?:\s+(\d{4}))?\s+mellan\s+([01]\d|2[0-3]):([0-5]\d)\s+och\s+([01]\d|2[0-3]):([0-5]\d)\s+på\s+(.+)/i.exec(text)
  if (!match) return { text, address: null, startsAt: null, endsAt: null }
  const [, weekday, dayText, monthText, explicitYear, h1, m1, h2, m2, place] = match
  const month = months.indexOf(monthText.toLowerCase()) + 1
  const day = Number(dayText)
  const year = explicitYear ? Number(explicitYear) : inferYear(month, day, reference, weekdays.indexOf(weekday?.toLowerCase()))
  const address = place.replace(/\s*\.\s*$/, '').trim()
  if (!year || !month || new Date(Date.UTC(year, month - 1, day)).getUTCMonth() !== month - 1) {
    return { text, address, startsAt: null, endsAt: null }
  }
  return {
    text, address,
    startsAt: stockholmTime(year, month, day, `${h1}:${m1}`),
    endsAt: stockholmTime(year, month, day, `${h2}:${m2}`),
  }
}

export interface ObjectDetail {
  id: number
  auctionId: string
  lotNumber: number
  title: string
  outcome: ItemOutcome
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

function parseOutcome(html: string, id: number): ItemOutcome {
  // The lot-specific heading also occurs without bid_font. Its first text node precedes the price spans.
  const heading = new RegExp(`<h3\\b[^>]*\\bclass="(?:[^"]*\\s)?bid_txt_${id}(?:\\s[^"]*)?"[^>]*>\\s*(?:<span\\b[^>]*>)?([^<]*)`, 'i')
  const status = decodeEntities(heading.exec(html)?.[1] ?? '').trim().toLowerCase()
  if (status === 'klubbslag') return 'sold'
  if (status === 'återropad') return 'unsold'
  return 'unknown'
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
  return {
    id, auctionId: lot[1], lotNumber: Number(lot[2]), title, description, images, categories,
    outcome: parseOutcome(html, id),
    viewing: viewing ? parseItemEvent(viewing, reference) : null,
    pickup: pickup ? parseItemEvent(pickup, reference) : null,
    fees: fees ? plainText(fees) : null, shippingNote, shippingOffered,
  }
}
