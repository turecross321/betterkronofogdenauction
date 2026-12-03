export const AUCTION_ORIGIN = 'https://auktion.kronofogden.se'
export const IMAGE_ORIGIN = 'https://pic09.auction2000.online'

export function isSwedishPlate(plate: string | null): plate is string {
  return plate?.length === 6 && /^[A-Z]{3}[0-9]{2}[A-Z0-9]$/.test(plate)
}

export function carInfoUrl(plate: string | null): string | null {
  return isSwedishPlate(plate) ? `https://www.car.info/sv-se/license-plate/S/${plate}` : null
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
