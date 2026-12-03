export const AUCTION_ORIGIN = 'https://auktion.kronofogden.se'
export const IMAGE_ORIGIN = 'https://pic09.auction2000.online'

export function expectedUrl(value: string | null, origin: string): string | null {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.origin === origin && url.protocol === 'https:' && !url.username && !url.password ? url.href : null
  } catch {
    return null
  }
}
