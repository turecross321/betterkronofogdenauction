import type { FeedItem } from './feed'
import type { Point } from './types'

export interface MailPreferences {
  mailOptOut: boolean
  favoriteEndMinutes: number
  digestEnabled: boolean
}

export interface FavoriteItem extends FeedItem {
  maxPrice: number | null
  pickupDate: number | null
}

export interface MapLot {
  id: number
  title: string
  address: string
  point: Point | null
}

export interface SimilarSale {
  id: number
  title: string | null
  price: number
  date: number | null
}
