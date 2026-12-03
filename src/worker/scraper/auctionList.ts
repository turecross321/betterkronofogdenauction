import { auctionCode, plainText } from './html.ts'

export interface AuctionCatalogue {
  id: string
  title: string
  status: 'active' | 'upcoming' | 'ended'
  itemCount: number
}

export function parseAuctionList(html: string): AuctionCatalogue[] {
  const upcoming = html.indexOf('id="new_auction"')
  const ended = html.indexOf('id="old_auction"', upcoming)
  if (upcoming < 0 || ended < 0) throw new Error('Missing auction catalogue tabs')
  const catalogues = new Map<string, AuctionCatalogue>()
  const link = new RegExp(
    `<a href="w\\.ObjectList\\?inC=KFM(?:&amp;|&)inA=(${auctionCode})"[^>]*>[^]*?</a>\\s*<span class="badge"><small>(\\d+)</small></span>`,
    'i',
  )

  for (const [section, past] of [[html.slice(upcoming, ended), false], [html.slice(ended), true]] as const) {
    const headings = section.split(/<h[14]\b[^>]*>/i)
    for (const block of headings.slice(1)) {
      const heading = block.indexOf('</h')
      const entry = link.exec(block)
      if (heading < 0 || !entry) continue
      const [, id, count] = entry
      const title = plainText(block.slice(0, heading))
      const active = id === 'WEB' || /budgivning pågår/i.test(plainText(block.slice(heading, entry.index)))
      if (title && !catalogues.has(id)) {
        catalogues.set(id, { id, title, status: past ? 'ended' : active ? 'active' : 'upcoming', itemCount: Number(count) })
      }
    }
  }
  return [...catalogues.values()]
}
