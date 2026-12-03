import type { SourceValue } from '../../shared/valuation'
import type { Env } from '../environment'
import { catalogText, identity, type Lot } from './matching'
import { hour, requestProvider, validPrice, type RequestJson } from './providers'

const base = 'https://api.tradera.com/v4/'
const mappings = [
  { leaf: '1395582', title: /^iphone \d/, names: ['iphone', 'apple iphone'] },
  { leaf: '1395582', title: /^samsung galaxy [as]\d/, names: ['samsung', 'samsung galaxy'] },
  { leaf: '1481604', title: /^ipad\b/, names: ['ipad', 'apple ipad'] },
  { leaf: '1395575', title: /^playstation 5\b/, names: ['playstation 5 konsoler', 'ps5 konsoler'] },
  { leaf: '1395575', title: /^xbox series [xs]\b/, names: ['xbox series x s konsoler', 'xbox series konsoler'] },
  { leaf: '1395575', title: /^nintendo switch\b/, names: ['nintendo switch konsoler'] },
  { leaf: '1395597', title: /^(?:klocka|armbandsur)\b/, names: ['armbandsur'] },
]
const mappedNames = new Set(mappings.flatMap(mapping => mapping.names))
interface Leaf { id: number; name: string }

export const traderaEnabled = (env: Env) => Boolean(env.TRADERA_APP_ID && env.TRADERA_APP_KEY)

export function traderaLeaves(body: unknown): Leaf[] {
  if (!Array.isArray(body) || !body.length) throw new Error('Invalid Tradera category tree')
  const leaves: Leaf[] = []
  const remaining = [...body]
  while (remaining.length) {
    const node: unknown = remaining.pop()
    if (!node || typeof node !== 'object') continue
    const { id, name, childCategories } = node as Record<string, unknown>
    if (Array.isArray(childCategories) && childCategories.length) {
      for (const child of childCategories) remaining.push(child)
    } else if ((childCategories === undefined || childCategories === null || Array.isArray(childCategories)) &&
      typeof id === 'number' && Number.isSafeInteger(id) && id > 0 && typeof name === 'string') {
      const normalized = catalogText(name)
      if (mappedNames.has(normalized)) leaves.push({ id, name: normalized })
    }
  }
  return leaves
}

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
  const key = identity(lot, 'tradera')
  if (!key) return
  const [title, ...details] = key.split('|')
  const mapping = mappings.find(entry => entry.leaf === lot.leaf_category_id && entry.title.test(title))
  const query = [title, ...details.filter(detail => !title.replace(/ /g, '').includes(detail.replace(/ /g, '')))].join(' ')
  if (!mapping || query.length < 3 || query.length > 100) return
  const db = env.DB
  const headers = { 'X-App-Id': env.TRADERA_APP_ID!, 'X-App-Key': env.TRADERA_APP_KEY!, Accept: 'application/json' }
  const cached = await db.prepare("SELECT cache FROM valuation_providers WHERE provider = 'tradera' AND cache_until > ?")
    .bind(clock()).first<string>('cache')
  if (!cached) {
    const response = await requestProvider(db, 'tradera', new URL('categories', base), traderaLeaves, request, headers, clock)
    if (response) {
      await db.prepare("UPDATE valuation_providers SET cache = ?, cache_until = ? WHERE provider = 'tradera'")
        .bind(JSON.stringify(response.data), clock() + 7 * 24 * hour).run()
    }
    defer?.()
    return
  }
  const leafIds = new Set((JSON.parse(cached) as Leaf[]).filter(leaf => mapping.names.includes(leaf.name)).map(leaf => leaf.id))
  if (leafIds.size !== 1) return
  const categoryId = String([...leafIds][0])
  const url = new URL('pricing/suggestion', base)
  url.search = new URLSearchParams({ query, categoryId }).toString()
  const response = await requestProvider(db, 'tradera', url, traderaSuggestion, request, headers, clock)
  if (!response) defer?.()
  return response?.data
}
