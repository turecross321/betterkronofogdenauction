import { expect, it } from 'vitest'
import { haversineKm, matchesQuery } from '../src/shared/query'
import type { SearchableItem } from '../src/shared/types'

const item: SearchableItem = {
  title: 'Återbrukad Äldre Elcykel Örn', description: 'Korg och belysning', itemNumber: 'F110108',
  bid: 0, startPrice: 3500, categoryIds: ['010', '1395585'],
  location: { address: 'Luleå', county: 'BD', lat: 65.5848, lng: 22.1567 },
}

it('matches normalized Swedish substrings and all, any and exclude terms', () => {
  expect(matchesQuery(item, { all: ['ÅTER', 'A\u0308LDRE', 'örn', 'cykel', 'korg'], any: ['bil', 'BELYS'], exclude: ['trasig'] })).toBe(true)
  expect(matchesQuery(item, { any: ['radio', 'bil'] })).toBe(false)
  expect(matchesQuery(item, { all: ['cykel', 'bil'] })).toBe(false)
  expect(matchesQuery(item, { exclude: ['LULEÅ'] })).toBe(false)
  expect(matchesQuery(item, { any: [' '] })).toBe(true)
})

it('filters by current effective price, category, county and distance', () => {
  expect(matchesQuery(item, { county: 'bd', category: '010', maxPrice: 3500 })).toBe(true)
  expect(matchesQuery(item, { county: 'AB' })).toBe(false)
  expect(matchesQuery(item, { category: '02' })).toBe(false)
  expect(matchesQuery(item, { maxPrice: 3499 })).toBe(false)
  expect(matchesQuery({ ...item, bid: 4500 }, { maxPrice: 4000 })).toBe(false)
  expect(matchesQuery({ ...item, startPrice: null }, { maxPrice: 5000 })).toBe(false)
  const stockholm = { lat: 59.3293, lng: 18.0686 }
  const lulea = { lat: 65.5848, lng: 22.1567 }
  expect(haversineKm(stockholm, lulea)).toBeCloseTo(726, -1)
  expect(matchesQuery(item, { distance: { from: stockholm, maxKm: 750 } })).toBe(true)
  expect(matchesQuery(item, { distance: { from: stockholm, maxKm: 700 } })).toBe(false)
  expect(matchesQuery({ ...item, location: null }, { distance: { from: stockholm, maxKm: 750 } })).toBe(false)
})

it('requires a whole word for single letters and two-letter terms', () => {
  expect(matchesQuery({ ...item, title: 'Bredbildstv och TV2' }, { all: ['tv'] })).toBe(false)
  expect(matchesQuery({ ...item, title: 'TV, tv-bänk' }, { all: ['tv'] })).toBe(true)
  expect(matchesQuery({ ...item, title: 'TV, tv-bänk' }, { exclude: ['tv'] })).toBe(false)
  expect(matchesQuery({ ...item, title: 'PS5' }, { all: ['5'] })).toBe(false)
  expect(matchesQuery({ ...item, title: 'PlayStation5' }, { all: ['PS5'] })).toBe(true)
  expect(matchesQuery({ ...item, title: 'Å-T' }, { all: ['å', 't'] })).toBe(true)
})
