import en from './en.json'
import sv from './sv.json'

export type Language = 'sv' | 'en'
export type Message = keyof typeof en
const messages: Record<Language, Record<Message, string>> = { sv, en }

export function locale(language: Language) {
  const languageTag = language === 'sv' ? 'sv-SE' : 'en-GB'
  const currency = new Intl.NumberFormat(languageTag, { style: 'currency', currency: 'SEK', maximumFractionDigits: 2, minimumFractionDigits: 0 })
  const numbers = new Intl.NumberFormat(languageTag, { maximumFractionDigits: 1 })
  const dates = new Intl.DateTimeFormat(languageTag, { dateStyle: 'medium', timeZone: 'Europe/Stockholm' })
  const timestamps = new Intl.DateTimeFormat(languageTag, { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Stockholm' })
  const times = new Intl.DateTimeFormat(languageTag, { timeStyle: 'short', timeZone: 'Europe/Stockholm' })
  return {
    t: (key: Message, values: Record<string, number | string> = {}) =>
      messages[language][key].replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? '')),
    money: currency.format,
    number: numbers.format,
    date: dates.format,
    timestamp: timestamps.format,
    recentTimestamp: (value: number) => dates.format(value) === dates.format(Date.now()) ? times.format(value) : timestamps.format(value),
  }
}

export type Locale = ReturnType<typeof locale>
