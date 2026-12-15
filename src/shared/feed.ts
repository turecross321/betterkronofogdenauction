import type { WarningTag } from './description'
import type { Bid, ItemEvent, ItemOutcome, Point } from './types'
import type { SimilarSale } from './planning'
import type { VehicleDetails } from './vehicleDetails'
import type { Estimate, EstimateSummary } from './valuation'

export const statuses = ['active', 'ended', 'all'] as const
export const sorts = ['ending', 'newest', 'price-asc', 'price-desc', 'bid', 'recently-ended'] as const
// 'defects' is not listed: nearly every lot had it, so as a tag or filter it told visitors nothing.
export const warningTags = ['untested', 'missing_keys', 'no_shipping', 'missing_parts'] as const satisfies readonly WarningTag[]
export type FeedStatus = typeof statuses[number]
export type FeedSort = typeof sorts[number]

export const defaultSort = (status: FeedStatus): FeedSort => status === 'ended' ? 'recently-ended' : 'ending'

export interface FeedItem {
  id: number
  lotNumber: number | null
  title: string | null
  status: 'active' | 'ended'
  outcome: ItemOutcome
  firstSeen: number
  endsAt: number | null
  endedAt: number | null
  bid: number | null
  startPrice: number | null
  finalPrice: number | null
  regnr: string | null
  vehicle: VehicleDetails | null
  address: string | null
  pickupAddress: string | null
  pickupPoint: Point | null
  warnings: WarningTag[]
  thumbnailUrl: string | null
  images: string[]
  estimate?: EstimateSummary | null
  discount?: number
}

export interface FeedDetail extends FeedItem {
  estimate?: Estimate | null
  url: string | null
  description: string | null
  itemNumber: string | null
  categoryIds: string[]
  category: { id: string; name: string } | null
  location: { address: string; county: string | null } | null
  viewing: ItemEvent | null
  pickup: ItemEvent | null
  fees: string | null
  shippingNote: string | null
  shippingOffered: boolean | null
  similarSales: SimilarSale[]
  // How the price rose, oldest first.
  bidHistory: Bid[]
  // Geocoding state of the pickup place, or null when the lot names no pickup place.
  pickupGeocode: 'pending' | 'located' | 'missing' | 'failed' | null
}

export interface SearchSummary {
  count: number
  soldCount: number
  unsoldCount: number
  unknownEndedCount: number
  pricedCount: number
  min: number | null
  median: number | null
  max: number | null
}

export interface FeedPage {
  items: FeedItem[]
  nextCursor: string | null
  summary?: SearchSummary
}

export interface Facet { id: string; name: string; count: number }
export interface FeedFacets { categories: Facet[]; counties: Facet[] }
export interface SyncStatus {
  activeItems: number
  queuedDetails?: number
  queuedOutcomes?: number
  pendingImages?: number
  sync: { source: string; last_success_at: number | null; consecutive_failures: number }[]
}
