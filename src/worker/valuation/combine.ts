import type { Estimate, MatchNote, SourceValue } from '../../shared/valuation'

export function median(sorted: number[]) {
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

export function comparableSales(prices: number[], matchNote: MatchNote): SourceValue | undefined {
  if (prices.length < 3) return
  const sorted = prices.sort((a, b) => a - b)
  const value = median(sorted)
  return {
    value, low: sorted[Math.floor((sorted.length - 1) * 0.25)],
    high: sorted[Math.ceil((sorted.length - 1) * 0.75)], sampleSize: sorted.length, matchNote,
  }
}

export function combine(sources: Estimate['sources'], conditionWarning: boolean): Estimate | undefined {
  const { manual, utrop, history, auctionet, tradera } = sources
  const market = [history, auctionet, tradera].filter(source => source !== undefined)
  const estimates = market.map(source => source.value).sort((a, b) => a - b)
  if (!estimates.length && !utrop && !manual) return
  const value = estimates.length ? median(estimates) : utrop?.value ?? manual!.value
  const values = utrop && market.length ? [utrop.value, ...estimates] : estimates
  const spread = values.length ? Math.max(...values) / Math.min(...values) : 1
  const consistent = market.every(source => source.high / source.low <= 2)
  const strongSample = market.some(source => (source.sampleSize ?? 0) >= 5)
  let confidence: Estimate['confidence'] = 'low'
  if (spread <= 1.6 && consistent && (strongSample || market.length >= 2 ||
    (utrop && market.some(source => (source.sampleSize ?? 0) >= 3 || source.high / source.low <= 1.35)))) confidence = 'medium'
  if (market.length >= 2 && strongSample && spread <= 1.25 && consistent) confidence = 'high'
  if (conditionWarning) confidence = confidence === 'high' ? 'medium' : 'low'
  return { value: manual?.value ?? value, confidence: manual ? (conditionWarning ? 'medium' : 'high') : confidence, sources }
}
