export interface Point {
  lat: number
  lng: number
}

export interface ItemLocation {
  address: string
  county: string | null
  lat: number | null
  lng: number | null
}

export interface ItemEvent {
  text: string
  address: string | null
  startsAt: number | null
  endsAt: number | null
}

export type ItemOutcome = 'sold' | 'unsold' | 'unknown'

export interface SearchableItem {
  title: string | null
  description: string | null
  itemNumber: string | null
  bid: number | null
  startPrice: number | null
  categoryIds: string[]
  location: ItemLocation | null
}

export interface Item extends SearchableItem {
  id: number
  auctionId: string
  lotNumber: number | null
  url: string | null
  thumbnailUrl: string | null
  images: string[]
  endsAt: number
  firstSeen: number
  underReserve: boolean
  buyNow: boolean
  stopLevel: string | null
  viewing: ItemEvent | null
  pickup: ItemEvent | null
  fees: string | null
  shippingNote: string | null
  shippingOffered: boolean | null
}

export interface ItemQuery {
  all?: string[]
  any?: string[]
  exclude?: string[]
  maxPrice?: number
  county?: string
  category?: string
  distance?: { from: Point; maxKm: number }
}

export interface Bid { at: number; amount: number }
