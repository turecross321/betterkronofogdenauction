const entities: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  aring: 'å', auml: 'ä', ouml: 'ö', Aring: 'Å', Auml: 'Ä', Ouml: 'Ö',
  eacute: 'é', Eacute: 'É', ndash: '–', mdash: '—', times: '×', laquo: '«', raquo: '»',
}

export function decodeEntities(html: string): string {
  return html.replace(/&(#(?:x[\da-f]+|\d+)|[a-z]+);/gi, (entity, value: string) => {
    if (value[0] !== '#') return entities[value] ?? entity
    const hex = value[1]?.toLowerCase() === 'x'
    const code = Number.parseInt(value.slice(hex ? 2 : 1), hex ? 16 : 10)
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      ? String.fromCodePoint(code) : '\ufffd'
  })
}

export function plainText(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim()
}

export const auctionCode = '[A-Za-z0-9_-]+'
export const imageBase = 'https://pic09\\.auction2000\\.online/aukpic/kfm/'
