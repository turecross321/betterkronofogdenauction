import type { SourceValue } from '../../shared/valuation'

export function utrop(price: number | null): SourceValue | undefined {
  if (!price || price < 0) return
  return { value: price, low: price, high: price, sampleSize: null, matchNote: 'auctioneerEstimate' }
}
