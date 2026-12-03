import { expect, it } from 'vitest'
import { productType } from '../src/shared/productTypes'
import { matchesQuery } from '../src/shared/query'
import { ftsSearchPhrase } from '../src/shared/searchText'

it('recognises the spellings of e-scooters and finds them all with one search', () => {
  for (const title of ['Elsparkcykel Navee', 'Elscooter Lyfco', 'KuKirin G4 El-Scooter']) {
    expect(productType(title)?.query).toBe('elsparkcykel')
    expect(matchesQuery({ title, description: null, itemNumber: null, bid: null, startPrice: null,
      location: null, categoryIds: [] }, { all: ['elsparkcykel'] })).toBe(true)
  }
  expect(ftsSearchPhrase('El-scooter')).toContain('"elscooter"')
  expect(productType('Elektrisk motorcykel iScooter A14')).toBeNull()
  expect(productType('TV-spel konsol')).toBeNull()
  expect(productType('TV LG 75')?.query).toBe('tv')
})
