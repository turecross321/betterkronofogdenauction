export interface LiveRow {
  id: number
  auctionId: string
  bid: number | null
  startPrice: number | null
  remainingSeconds: number
  hidden: boolean
  underReserve: boolean
  buyNow: boolean
  stopLevel: string | null
}

export function parseLivePath(script: string): string {
  const paths = new Set([...script.matchAll(/(["'])(\/auktemp\/[A-Za-z0-9_-]+\.ajax)(?:\?)?\1/g)].map(match => match[2]))
  if (paths.size !== 1) throw new Error('Missing or ambiguous live data path')
  return [...paths][0]
}

const number = "(\\d{1,10})"
const text = "([^'\\\\<>\\r\\n]{0,80})"
const fields = [number, text, '(-?\\d{1,10})', number, number, number, number, text, '([A-Za-z0-9_-]+)', '([01])', '([01])', text, text, text]
const rowPattern = new RegExp(`^Matrix\\[(\\d+)\\]\\s*=\\s*\\[\\s*'${fields.join("'\\s*,\\s*'")}'\\s*\\]\\s*;$`)
const header = /^var\s+Matrix\s*=\s*new\s+Array\(\)\s*;$/
const footer = /^gblLiveLoopInter\s*=\s*\d+;\s*gblAuctionType\s*=\s*"[WKR]";\s*var\s+gblLiveFileTimeStamp\s*=\s*"\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}";$/

function price(value: string): number | null {
  if (value === '-1') return null
  if (value === '0') return 0
  if (!/^\d{1,10}(?:[ \u00a0]\d{3})*\s+SEK$/.test(value)) throw new Error('Malformed live start price')
  const amount = Number(value.replace(/\s+|SEK/g, ''))
  if (!Number.isSafeInteger(amount)) throw new Error('Live start price is out of range')
  return amount
}

export function parseLiveData(data: string): LiveRow[] {
  const lines = data.trim().split(/\r?\n/)
  if (!header.test(lines[0].trim()) || !footer.test(lines.at(-1)!.trim())) {
    throw new Error('Incomplete live data')
  }
  const rows: LiveRow[] = []
  const ids = new Set<number>()
  for (let i = 1; i < lines.length - 1; i++) {
    const match = rowPattern.exec(lines[i].trim())
    if (!match || Number(match[1]) !== rows.length) throw new Error('Malformed or missing live row')
    const [, , idText, bidText, bidValue, days, hours, minutes, seconds, startPrice, auctionId, underReserve, buyNow, stopLevel] = match
    const id = Number(idText)
    if (!id || ids.has(id) || Number(hours) > 23 || Number(minutes) > 59 || Number(seconds) > 59
      || Number(days) > 3650 || Number(bidValue) < -1 || (bidText === '-1') !== (bidValue === '-1')
      || (bidText === '0') !== (bidValue === '0')) throw new Error('Invalid live row values')
    ids.add(id)
    const hidden = bidText === '-1'
    rows.push({
      id, auctionId, bid: hidden ? null : Number(bidValue), startPrice: price(startPrice),
      remainingSeconds: (((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60) + Number(seconds),
      hidden, underReserve: underReserve === '1', buyNow: buyNow === '1', stopLevel: stopLevel || null,
    })
  }
  return rows
}
