import type { FeedItem } from './feed'

export interface MailPreferences {
  mailOptOut: boolean
  favoriteEndMinutes: number
  digestEnabled: boolean
}

export interface FavoriteItem extends FeedItem {
  maxPrice: number | null
  pickupDate: number | null
}

export interface SimilarSale {
  id: number
  title: string | null
  price: number
  date: number | null
}
