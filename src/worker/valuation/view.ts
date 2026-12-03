import { marketSources, type Confidence, type Estimate, type MarketSource } from '../../shared/valuation'
import { utrop } from './utrop.ts'

// SQL and the detail response use the same effective estimate so Deal ranking and alert checks agree.
export const valuationJoins = (now = "unixepoch('subsec') * 1000") => `
  LEFT JOIN item_estimates v ON v.item_id = i.id AND i.status = 'active'
    AND (v.ends_at > (${now}) OR v.ends_at IS NULL)
`
const startValue = "CASE WHEN i.status = 'active' AND i.start_price > 0 THEN i.start_price END"

export function valuationFields(tradera: boolean) {
  const value = tradera ? 'v.value' : 'v.base_value'
  const confidence = tradera ? 'v.confidence' : 'v.base_confidence'
  const sources = tradera ? 'v.sources' : "json_remove(v.sources, '$.tradera')"
  const market = marketSources.filter(name => tradera || name !== 'tradera')
  return {
    value: `COALESCE(${value}, ${startValue})`,
    confidence: `COALESCE(${confidence}, 'low')`,
    sources,
    // True when the estimate rests on comparable sales or outside prices, not on the start price alone.
    market: `(${market.map(name => `json_type(${sources}, '$.${name}') IS NOT NULL`).join(' OR ')})`,
    // JSON array of the outside sources behind the estimate, for the compact card line.
    basis: `(SELECT json_group_array(key) FROM json_each(${sources}) WHERE key IN (${market.map(name => `'${name}'`).join(', ')}))`,
  }
}

export const parseBasis = (json: string | null | undefined): MarketSource[] =>
  json ? (JSON.parse(json) as MarketSource[]).filter(name => (marketSources as readonly string[]).includes(name)) : []

export interface EstimateRow {
  estimateValue: number | null
  confidence: Confidence
  sources: string | null
}

export function estimateFromRow(row: EstimateRow, startPrice: number | null): Estimate | null {
  if (row.estimateValue === null) return null
  const sources: Estimate['sources'] = row.sources ? JSON.parse(row.sources) : {}
  sources.utrop ??= utrop(startPrice)
  const basis = marketSources.filter(name => sources[name])
  return { value: row.estimateValue, confidence: row.confidence, basis, sources }
}
