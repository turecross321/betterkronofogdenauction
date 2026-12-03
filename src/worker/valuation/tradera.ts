import type { SourceValue } from '../../shared/valuation'
import { isLocal, type Env } from '../environment'
import type { Lot } from './matching'
import { hour, requestProvider, validPrice, type RequestJson } from './providers'
import { traderaLeaves, verifiedTraderaLeaves, type TraderaLeaves } from './traderaCategories'
import { matchTradera } from './traderaMatch'

const base = 'https://api.tradera.com/v4/'

export const traderaEnabled = (env: Env) => Boolean(env.TRADERA_APP_ID && env.TRADERA_APP_KEY)

export function traderaSuggestion(body: unknown): SourceValue | undefined {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid Tradera response')
  const { low, high, suggested, currency } = body as Record<string, unknown>
  if (currency !== 'SEK' || !validPrice(low) || !validPrice(high) || !validPrice(suggested) ||
    low > suggested || suggested > high) return
  return { value: suggested, low, high, sampleSize: null, matchNote: 'traderaSuggestion' }
}

export async function tradera(
  env: Env, lot: Lot, request: RequestJson, clock: () => number, defer?: () => void,
): Promise<SourceValue | undefined> {
  if (!traderaEnabled(env)) return
  const match = matchTradera(lot)
  if (!match) return
  const { category, query } = match
  const db = env.DB
  const headers = { 'X-App-Id': env.TRADERA_APP_ID!, 'X-App-Key': env.TRADERA_APP_KEY!, Accept: 'application/json' }
  // The cloud job uses the category IDs validated offline. A full catalogue refresh
  // shares local quotas but stays outside the Worker CPU budget.
  let leaves = verifiedTraderaLeaves
  if (isLocal(env)) {
    const cached = await db.prepare("SELECT cache FROM valuation_providers WHERE provider = 'tradera' AND cache_until > ?")
      .bind(clock()).first<string>('cache')
    if (!cached || cached.startsWith('[')) {
      const response = await requestProvider(db, 'tradera', new URL('categories', base), traderaLeaves, request, headers, clock)
      if (response) {
        await db.prepare("UPDATE valuation_providers SET cache = ?, cache_until = ? WHERE provider = 'tradera'")
          .bind(JSON.stringify(response.data), clock() + 7 * 24 * hour).run()
      }
      defer?.()
      return
    }
    leaves = JSON.parse(cached) as TraderaLeaves
  }
  const id = leaves[category]
  if (!id) return
  const categoryId = String(id)
  const url = new URL('pricing/suggestion', base)
  url.search = new URLSearchParams({ query, categoryId }).toString()
  const response = await requestProvider(db, 'tradera', url, traderaSuggestion, request, headers, clock)
  if (!response) defer?.()
  return response?.data
}
