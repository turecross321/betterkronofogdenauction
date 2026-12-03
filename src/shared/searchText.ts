const playstation5 = /(?<![\p{L}\p{N}])(?:playstation\s*5|ps5)(?![\p{L}\p{N}])/gu
const playstation5Spellings = ['playstation 5', 'playstation5', 'ps5']

// Sellers write the same scooter many ways: Elsparkcykel, Elscooter, El-Scooter.
const eScooter = /(?<![\p{L}\p{N}])el[- ]?(?:sparkcyk(?:larna|lar|eln|el)|scooter(?:rna|n|s)?)(?![\p{L}\p{N}])/gu
const eScooterSpellings = ['elsparkcyk', 'el-sparkcyk', 'el sparkcyk', 'elscooter', 'el-scooter', 'el scooter']

export const isShortTerm = (term: string) => [...term].length <= 2
export const wholeWord = (term: string) => /^[\p{L}\p{M}\p{N}]+$/u.test(term)

export function foldSearchText(text: string): string {
  return text.normalize('NFC').toLowerCase().replace(/\s+/gu, ' ').trim()
}

export function normalizeSearchText(text: string): string {
  return foldSearchText(text).replace(playstation5, 'playstation 5').replace(eScooter, 'elsparkcykel')
}

// The trigram index stores the original fields, including records from older crawls.
// Expand aliases into a quoted MATCH expression so all spellings find the same records.
export function ftsSearchPhrase(text: string): string {
  const phrase = normalizeSearchText(text)
  if (!phrase) return ''
  const quote = (value: string) => `"${value.replaceAll('"', '""')}"`
  if (phrase === 'playstation') return '("playstation" OR "ps5")'
  if (phrase === 'elsparkcykel') return `(${eScooterSpellings.map(quote).join(' OR ')})`
  const parts = phrase.split(playstation5)
  if (parts.length === 1) return quote(phrase)
  const phrases = playstation5Spellings.map(alias => quote(parts.join(alias)))
  return `(${phrases.join(' OR ')})`
}

// Keep aliases together while allowing different terms to match across title and description.
export function searchTerms(text: string): string[] {
  const phrase = normalizeSearchText(text)
  return [...new Set(phrase.match(/playstation 5(?![\p{L}\p{N}])|\S+/gu) ?? [])]
}
