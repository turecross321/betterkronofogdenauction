const escapeText = (value: string) => value.replace(/\\/g, '\\\\').replace(/\r\n|\r|\n/g, '\\n')
  .replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
const utc = (at: number) => new Date(at).toISOString().replace(/[-:]|\.\d{3}/g, '')

function fold(line: string) {
  const encoder = new TextEncoder()
  let bytes = 0
  let result = ''
  for (const character of line) {
    const size = encoder.encode(character).length
    if (bytes + size > 75) {
      result += '\r\n '
      bytes = 1
    }
    result += character
    bytes += size
  }
  return result
}

export function calendarEvent(event: {
  itemId: number; kind: 'viewing' | 'pickup' | 'end'; title: string; startsAt: number
  endsAt?: number | null; address?: string | null; url?: string | null
}, now = Date.now()) {
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Auction Overview//Lot calendar//EN',
    'BEGIN:VEVENT', 'UID:' + event.itemId + '-' + event.kind + '@auction-overview',
    'DTSTAMP:' + utc(now), 'DTSTART:' + utc(event.startsAt),
    ...(event.endsAt == null ? [] : ['DTEND:' + utc(event.endsAt)]),
    'SUMMARY:' + escapeText(event.title),
    ...(event.address ? ['LOCATION:' + escapeText(event.address)] : []),
    ...(event.url && !/[\r\n]/.test(event.url) ? ['URL:' + event.url] : []),
    'END:VEVENT', 'END:VCALENDAR', '',
  ].map(fold).join('\r\n')
}
