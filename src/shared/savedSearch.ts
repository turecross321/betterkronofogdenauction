import { statuses, sorts, warningTags, type FeedSort, type FeedStatus } from './feed'
import type { WarningTag } from './description'

export interface SearchForm {
  name: string
  q: string
  exclude: string
  maxPrice: number | null
  category: string
  county: string
  shipping: boolean
  warning: WarningTag[]
  status: FeedStatus
  sort: FeedSort | null
  delivery: 'instant' | 'digest'
}

export interface SavedSearch extends SearchForm {
  id: number
  paused: boolean
}

export function searchParams(search: SearchForm, includeView = false) {
  const params = new URLSearchParams()
  for (const key of ['q', 'exclude', 'category', 'county'] as const) {
    if (search[key]) params.set(key, search[key])
  }
  if (search.maxPrice !== null) params.set('maxPrice', String(search.maxPrice))
  if (search.shipping) params.set('shipping', '1')
  for (const warning of search.warning) params.append('warning', warning)
  if (includeView && search.status !== 'active') params.set('status', search.status)
  if (includeView && search.sort) params.set('sort', search.sort)
  return params
}

export function searchFromParams(params: URLSearchParams): SearchForm {
  const q = params.get('q') ?? ''
  const maxPrice = params.get('maxPrice')
  return {
    name: q.slice(0, 80), q, exclude: params.get('exclude') ?? '',
    maxPrice: maxPrice && /^\d+$/.test(maxPrice) && Number.isSafeInteger(Number(maxPrice)) ? Number(maxPrice) : null,
    category: params.get('category') ?? '', county: params.get('county') ?? '',
    shipping: params.get('shipping') === '1', warning: warningTags.filter(tag => params.getAll('warning').includes(tag)),
    status: statuses.find(value => value === params.get('status')) ?? 'active',
    sort: sorts.find(value => value === params.get('sort')) ?? null,
    delivery: 'instant',
  }
}
