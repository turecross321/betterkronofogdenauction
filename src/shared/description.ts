const warnings = {
  defects: /\b(?:defekt(?:a|er)?\b|trasig[at]?\b|fungerar inte\b|iakttagna brister\s*:\s*(?!\s*(?:inga|ej)\b)[\p{L}\p{N}])/iu,
  untested: /\b(?:(?:ej|inte|icke)\s+(?:funktions?[ -]*)?(?:testa|prova)(?:de?|t)\b|(?:funktionstest|test)\s+(?:ej|inte)\s+(?:utfört|genomfört)\b)/iu,
  missing_keys: /\b(?:nyck(?:lar(?:na)?|eln?)\s+saknas|saknar\s+nyck(?:lar|el)|inga\s+nycklar)\b/iu,
  no_shipping: /\b(?:inte erbjuda frakt|ingen frakt|erbjuder inte frakt|frakt erbjuds (?:inte|ej)|kan (?:inte|ej) fraktas|skickas (?:inte|ej))\b/iu,
  missing_parts: /\b(?:(?:laddaren?|handkontroll\w*|batteri\w*|fjärrkontroll\w*|nätkabeln?|strömkabeln?|delar)\s+saknas|(?:saknar|utan)\s+(?:laddare|handkontroll|batteri|fjärrkontroll|nätkabel|strömkabel)|inte komplett|missing parts)\b/iu,
} as const

export type WarningTag = keyof typeof warnings

export function extractDescriptionMetadata(description: string | null): { regnr: string | null; warningTags: WarningTag[] } {
  const text = description?.normalize('NFC') ?? ''
  const registration = /\b(?:registrerings(?:nummer|nr)|reg(?:\s*\.?\s*nr\.?)?)\s*[:.]?\s*([a-z]{3})[ -]?(\d{2}[a-z\d])\b/i.exec(text)
  const warningTags = (Object.keys(warnings) as WarningTag[]).filter(tag => warnings[tag].test(text))
  return { regnr: registration ? (registration[1] + registration[2]).toUpperCase() : null, warningTags }
}
