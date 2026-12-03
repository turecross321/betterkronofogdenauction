import type { Confidence, Estimate } from '../../shared/valuation'
import { manual } from './manual.ts'
import { utrop } from './utrop.ts'

// SQL and the detail response use the same effective estimate so Deal ranking and alert checks agree.
export const valuationJoins = (user = '?', now = "unixepoch('subsec') * 1000") => `
  LEFT JOIN item_estimates v ON v.item_id = i.id AND i.status = 'active'
    AND (v.ends_at > (${now}) OR v.ends_at IS NULL)
  LEFT JOIN manual_values m ON m.item_id = i.id AND m.user_id = ${user} AND m.value > 0
`
const startValue = "CASE WHEN i.status = 'active' AND i.start_price > 0 THEN i.start_price END"

export function valuationFields(tradera: boolean) {
  const value = tradera ? 'v.value' : 'v.base_value'
  const confidence = tradera ? 'v.confidence' : 'v.base_confidence'
  const warning = `EXISTS (SELECT 1 FROM json_each(i.warning_tags)
    WHERE value IN ('defects', 'untested', 'missing_keys', 'missing_parts'))`
  return {
    value: `COALESCE(m.value, ${value}, ${startValue})`,
    confidence: `CASE WHEN m.value IS NULL THEN COALESCE(${confidence}, 'low')
      WHEN ${warning} THEN 'medium' ELSE 'high' END`,
    sources: tradera ? 'v.sources' : "json_remove(v.sources, '$.tradera')",
  }
}

export interface EstimateRow {
  estimateValue: number | null
  confidence: Confidence
  sources: string | null
  manualValue: number | null
}

export function estimateFromRow(row: EstimateRow, startPrice: number | null): Estimate | null {
  if (row.estimateValue === null) return null
  const sources: Estimate['sources'] = row.sources ? JSON.parse(row.sources) : {}
  sources.utrop ??= utrop(startPrice)
  sources.manual = manual(row.manualValue)
  return { value: row.estimateValue, confidence: row.confidence, sources }
}
