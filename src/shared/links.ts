export const AUCTION_ORIGIN = 'https://auktion.kronofogden.se'
export const IMAGE_ORIGIN = 'https://pic09.auction2000.online'
export const TRANSPORTSTYRELSEN_URL = 'https://fordon-fu-regnr.transportstyrelsen.se/'

export function isSwedishPlate(plate: string | null): plate is string {
  return plate?.length === 6 && /^[A-Z]{3}[0-9]{2}[A-Z0-9]$/.test(plate)
}

export function carInfoUrl(plate: string | null): string | null {
  return isSwedishPlate(plate) ? `https://www.car.info/sv-se/license-plate/S/${plate}` : null
}

export function blocketCarUrl(name: string, year: number | null): string {
  const params = new URLSearchParams({ q: name })
  if (year !== null) {
    params.set('year_from', String(year - 1))
    params.set('year_to', String(year + 1))
  }
  return `https://www.blocket.se/mobility/search/car?${params}`
}

export function marketplaceLinks(name: string, language: 'sv' | 'en', car: boolean, year: number | null) {
  const query = encodeURIComponent(name)
  return [
    ['tradera', `https://www.tradera.com/search?q=${query}`],
    ['blocket', car ? blocketCarUrl(name, year) : `https://www.blocket.se/annonser/hela_sverige?q=${query}`],
    ['prisjakt', `https://www.prisjakt.nu/search?search=${query}`],
    ['auctionet', `https://auctionet.com/${language}/search?q=${query}`],
  ] as const
}

export function expectedUrl(value: string | null, origin: string): string | null {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.origin === origin && url.protocol === 'https:' && !url.username && !url.password ? url.href : null
  } catch {
    return null
  }
}
