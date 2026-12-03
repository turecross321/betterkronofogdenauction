import type { SourceValue } from '../../shared/valuation'

export function manual(value: number | null): SourceValue | undefined {
  if (!value) return
  return { value, low: value, high: value, sampleSize: null, matchNote: 'yourManualValue' }
}
