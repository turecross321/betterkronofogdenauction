// Link previews (Discord, Messenger, iMessage and the like) read Open Graph tags without running scripts,
// so the front page and lot links get theirs written into the HTML here.
import { expectedUrl, IMAGE_ORIGIN } from '../shared/links'
import { publicOrigin, type Env } from './environment'

interface Lot {
  title: string; status: string; outcome: string; bid: number | null; startPrice: number | null
  finalPrice: number | null; endsAt: number | null; address: string | null; image: string | null
}

const escape = (text: string) => text.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`)

function describe(lot: Lot, en: boolean) {
  const kronor = (value: number) => `${new Intl.NumberFormat('sv-SE').format(value)} kr`
  const parts: string[] = []
  if (lot.status === 'closed') {
    parts.push(en ? 'Ended' : 'Avslutad')
    if (lot.outcome !== 'unsold' && lot.finalPrice !== null) parts.push(`${en ? 'final price' : 'slutpris'} ${kronor(lot.finalPrice)}`)
  } else {
    if (lot.bid) parts.push(`${en ? 'Current bid' : 'Aktuellt bud'} ${kronor(lot.bid)}`)
    else if (lot.startPrice !== null) parts.push(`${en ? 'Starting price' : 'Utropspris'} ${kronor(lot.startPrice)}`)
    if (lot.endsAt !== null) parts.push(`${en ? 'ends' : 'slutar'} ${new Intl.DateTimeFormat(en ? 'en-GB' : 'sv-SE', {
      day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Stockholm',
    }).format(lot.endsAt)}`)
  }
  if (lot.address) parts.push(lot.address)
  return parts.join(' · ')
}

async function findLot(db: D1Database, id: number) {
  return db.prepare(`
    SELECT i.title, i.status, i.outcome, i.bid, i.start_price AS startPrice, i.final_price AS finalPrice,
      i.ends_at AS endsAt, l.address,
      COALESCE((SELECT url FROM item_images WHERE item_id = i.id ORDER BY position LIMIT 1), i.thumbnail_url) AS image
    FROM items i LEFT JOIN locations l ON l.id = i.location_id
    WHERE i.id = ? AND i.status IN ('active', 'closed') AND i.title IS NOT NULL
  `).bind(id).first<Lot>()
}

export async function sharePage(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url)
  // A fresh request: a conditional one could come back as an empty 304 with nothing to add tags to.
  const page = await env.ASSETS!.fetch(new Request(new URL('/', url)))
  if (!page.ok) return page

  const en = url.searchParams.get('lang') === 'en'
  const item = url.searchParams.get('item') ?? ''
  // A preview is a nicety: if the lookup fails, the page must still load.
  const lot = /^\d{1,15}$/.test(item) ? await findLot(env.DB, Number(item)).catch(() => null) : null
  const origin = publicOrigin(env, url) ?? url.origin
  const query = new URLSearchParams()
  if (en) query.set('lang', 'en')
  if (lot) query.set('item', item)
  const image = lot ? expectedUrl(lot.image, IMAGE_ORIGIN) : null
  const site = en ? 'Auction Overview' : 'Auktionsöversikten'
  const unofficial = en ? 'Unofficial, not affiliated with Kronofogden.' : 'Inofficiell, utan koppling till Kronofogden.'
  const tags: [string, string][] = [
    ['og:type', 'website'], ['og:site_name', site], ['og:locale', en ? 'en_GB' : 'sv_SE'],
    ['og:title', lot?.title ?? site],
    ['og:description', lot ? `${describe(lot, en)}. ${unofficial}` : `${en
      ? "Search and follow the Swedish Enforcement Authority's online auctions."
      : 'Sök och bevaka Kronofogdens nätauktioner.'} ${unofficial}`],
    ['og:url', `${origin}/${query.size ? `?${query}` : ''}`],
    ...(image ? [['og:image', image]] as [string, string][] : []),
  ]
  const meta = tags.map(([name, content]) => `<meta property="${name}" content="${escape(content)}">`)
  meta.push(`<meta name="twitter:card" content="${image ? 'summary_large_image' : 'summary'}">`)
  const html = (await page.text()).replace('</head>', () => `${meta.join('\n')}\n</head>`)

  const headers = new Headers(page.headers)
  for (const name of ['ETag', 'Content-Length', 'Content-Encoding']) headers.delete(name)
  return new Response(request.method === 'HEAD' ? null : html, { status: page.status, headers })
}
