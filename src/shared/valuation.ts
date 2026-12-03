export type Confidence = 'low' | 'medium' | 'high'
export type SourceName = 'utrop' | 'history' | 'auctionet' | 'tradera'
// Sources that compare with real prices elsewhere. The start price (utrop) alone is not a market valuation.
export const marketSources = ['history', 'auctionet', 'tradera'] as const satisfies readonly SourceName[]
export type MarketSource = typeof marketSources[number]
export type MatchNote = 'auctioneerEstimate' | 'matchingLocalSales' | 'matchingAuctionetSales' | 'traderaSuggestion'

export interface SourceValue {
  value: number
  low: number
  high: number
  sampleSize: number | null
  matchNote: MatchNote
}

export interface EstimateSummary {
  value: number
  confidence: Confidence
  // Outside sources behind the value. Empty when the value only repeats the start price.
  basis: MarketSource[]
}

export interface Estimate extends EstimateSummary {
  sources: Partial<Record<SourceName, SourceValue>>
}

export interface DealPreferences {
  enabled: boolean
  threshold: number
  windowMinutes: number
  searchId: number | null
  categoryId: string | null
}

export const defaultDealPreferences: DealPreferences = {
  enabled: false, threshold: 60, windowMinutes: 120, searchId: null, categoryId: null,
}

export function feePercentage(text: string | null): number | null {
  const fee = text?.trim()
  if (!fee) return null
  if (/^(?:inga avgifter tillkommer|no fees apply)[.!]?$/i.test(fee)) return 0
  const match = /^(?:inropsavgift|köparprovision|köparavgift|slagavgift|buyer's premium)(?:\s*[:=]\s*|\s+)(\d{1,2}(?:[.,]\d{1,2})?)\s*%(?:\s+(?:inkl\.? moms|incl\.? VAT))?[.!]?$/i.exec(fee)
  return match ? Number(match[1].replace(',', '.')) : null
}

export function suggestedMaxBid(estimate: number, transport: number, fees: number, percentage: number | null): number {
  const remaining = Math.max(0, estimate - transport - fees)
  return Math.floor(remaining / (1 + (percentage ?? 0) / 100) + 1e-8)
}
