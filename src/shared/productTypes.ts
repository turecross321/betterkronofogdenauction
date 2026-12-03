// Kinds of goods that Kronofogden's categories lump together (e-scooters sit among "other bicycles").
// A lot whose title names one gets a shortcut to a search for all of them.
const word = (pattern: string) => new RegExp('(?<![\\p{L}\\p{N}])(?:' + pattern + ')', 'iu')

export const productTypes = [
  { label: 'allEScooters', query: 'elsparkcykel', title: word('el[- ]?sparkcyk|el[- ]?scooter') },
  { label: 'allEBikes', query: 'elcykel', title: word('elcykel') },
  { label: 'allMopeds', query: 'moped', title: word('moped') },
  { label: 'allIphones', query: 'iphone', title: word('iphone') },
  { label: 'allIpads', query: 'ipad', title: word('ipad') },
  { label: 'allPlaystations', query: 'playstation', title: word('playstation|ps5') },
  { label: 'allTvs', query: 'tv', title: word('tv(?![\\p{L}\\p{N}-])') },
] as const

export const productType = (title: string | null) => productTypes.find(type => type.title.test(title ?? '')) ?? null
