import { expect, it } from 'vitest'
import { traderaSuggestion } from '../src/worker/valuation/tradera'
import { traderaLeaves } from '../src/worker/valuation/traderaCategories'
import { matchTradera } from '../src/worker/valuation/traderaMatch'

it('resolves exact, unique Tradera leaves and keeps the reduced cache', () => {
  const tv = { id: 170703, name: 'TV-apparater' }
  const ps5 = { id: 1000006, name: 'PS5 konsoler' }
  const tree = [{ name: 'TV-spel & Datorspel', childCategories: [
    { name: 'PlayStation', childCategories: [
      { name: 'PlayStation 5 - PS5', childCategories: [ps5] },
    ] },
  ] }, tv, { name: 'Mobiltelefoner', childCategories: [{ id: 260103, name: 'Android' }] },
  { name: 'Surfplattor', childCategories: [{ id: 344237, name: 'Android' }] }]
  expect(traderaLeaves(tree)).toEqual({ tv: 170703, ps5: 1000006, android: 260103 })
  expect(traderaLeaves([...tree, { id: 999, name: 'PS5 konsoler' }])).toEqual({ tv: 170703, android: 260103 })
  expect(traderaSuggestion({ low: 5750, high: 7902, suggested: 6701, currency: 'SEK' })).toMatchObject({ value: 6701 })
})

it('maps identifiable goods while skipping bundles, model-less equipment and unweighted gold', () => {
  const lot = (title: string, leaf: string, description = '', category = '') =>
    ({ id: 1, title, description, leaf_category_id: leaf, category_id: category, regnr: null, warning_tags: '[]' })
  expect(matchTradera(lot('PlayStation 5', '1395575', 'CFI-1216A'))?.category).toBe('ps5')
  expect(matchTradera(lot('PlayStation 5 med tillbehör', '1395575', 'CFI-1216A'))).toBeUndefined()
  expect(matchTradera(lot('TV TCL 98 tum', '1395580', 'Modell 98C735'))?.category).toBe('tv')
  expect(matchTradera(lot('TV TCL 98 tum', '1395580'))).toBeUndefined()
  expect(matchTradera(lot('Mutterdragare Makita DTW300', '1395596'))?.category).toBe('driver')
  expect(matchTradera(lot('Racercykel 3T Strada', '1481596', '', '010'))?.category).toBe('roadBike')
  expect(matchTradera(lot('Guldring 18K', '1395598', 'Vikt 5 gram'))).toEqual({ category: 'rings', query: 'guldring 18k 5g' })
  expect(matchTradera(lot('Guldring 18K', '1395598'))).toBeUndefined()
})
