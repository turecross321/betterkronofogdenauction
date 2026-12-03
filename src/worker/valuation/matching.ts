import { extractDescriptionMetadata } from '../../shared/description.ts'

export interface Lot {
  id: number
  title: string | null
  description: string | null
  category_id: string | null
  leaf_category_id: string | null
  regnr: string | null
  warning_tags: string
}

const excludedCategories = new Set([
  '05', '07', '08', '09', '010', '015', '021', '024', '025', '028', '029', '030', '031', '032', '034', '038',
  '1395583', '1481597', '1481608',
])
const vehicleTitle = /^(?:lastbil|buss|släpvagn|husbil|husvagn|moped|motorcykel|elsparkcykel|elscooter|elcykel|traktor|snöskoter|fyrhjuling|atv|cf[ -]?moto|grävmaskin|hjullastare|motorbåt|segelbåt)\b/iu
const plural = /\b(?:spelkonsoler|guldringar|guldsmycken|fåtöljer|stolar|ljusstakar|delar|accessories|consoles|controllers|assorted|multiples)\b/iu
const extras = /\b(?:bundle|bundled|multipack|lot of|collection of|job lot|set of|paket|varuparti\w*|parti|samling|diverse|blandat|flera|flertal|komplett set|med tillbehör|with accessories|(?:med|with) extra|endast (?:hus|delar)|body only|for parts|reservdel\w*|tillbehör till|(?:inte|ej) komplett|incomplete)\b/iu
const quantity = /(?:^|[^\p{L}\p{N}])(?:[2-9]|[1-9]\d+|två|tre|fyra|fem|sex|sju|åtta|nio|tio|two|three|four|five)\s*(?:st(?:ycken)?\b|x\s|-pack\b|konsoler?\b|spel\b|handkontroll\w*\b|kontroll\w*\b|controllers?\b|games\b|objekt\b|enheter\b|iphones?\b|telefoner?\b|klockor\b|watches\b|batterier\b|batteries\b|verktyg\b|laddare\b)/iu
const accessory = /\b(?:handkontroll\w*|controllers?|skal|case for|skärmskydd|laddningsstation\w*|dockningsstation\w*|laddare|chargers?|armband till|replacement|fodral|kartong)\b/iu
const standaloneAccessory = /^(?:skydd|hölje|filter|hållare|batteri|battery|adapter|kablage|cables?|kablar?|strömkabel|stativ|wall mount|mount|remote(?: control)?|fjärrkontroll|reservdel|parts?|watch strap|watch band|armband till|objektiv|lens)\b/iu
const additions = /(?:\b(?:med|with|inkl(?:usive)?|plus|samt|and|och)\s+|\+\s*)(?:en\s+|ett\s+|a\s+)?(?:konsol|spel\b|games?\b|vr\b|headset|laddnings?station|laddstation|skärm\b|monitor\b|objektiv\b|lens\b)/iu
const partDescription = /^\s*(?:skärm|display|screen|batteri|battery|skal|fodral|kartong|delar|parts|reservdelar)\s+(?:till|för|for)\b/imu

export function catalogText(text: string): string {
  return text.toLowerCase().normalize('NFC')
    .replace(/(\d)\s*["″”]/g, '$1 tum')
    .replace(/\b(\d+)\s*(?:inch(?:es)?|tum)\b/g, '$1 tum')
    .replace(/\b(?:sony\s+)?(?:play\s*station\s*([1-5])|ps\s*([1-5]))\b/g, (_, a, b) => 'playstation ' + (a ?? b))
    .replace(/\bkukurin\b/g, 'kukirin')
    .replace(/\b(?:märkt(?:a)?|fabrikat|modellnummer|modell)\b/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/ +/g, ' ')
}

function descriptionText(description: string | null) {
  return (description ?? '').slice(0, 4000).split(/\n(?:Vi säljer all egendom|Vi kan inte erbjuda frakt|För detta objekt erbjuds frakt)/i)[0]
}

const parts = ['laddar(?:e|en)|charger', 'handkontroll\\w*|controllers?', 'batteri\\w*|battery',
  'nätkabel\\w*|strömkabel\\w*|power cable', 'fjärrkontroll\\w*|remote', 'delar|parts', 'nyck\\w*|keys?']
  .map(part => new RegExp('(?:^|[^\\p{L}])(?:(?:' + part + ')(?:\\s+(?:medföljer|ingår|är))?\\s+(?:saknas|missing|inte|ej)' +
    '|(?:saknar|utan|missing|no)\\s+(?:' + part + '))\\b', 'iu'))

function missingParts(text: string): number[] {
  return parts.flatMap((pattern, index) => pattern.test(text) ? [index] : [])
}

export function conditionWarning(lot: Lot): boolean {
  return /"(?:defects|untested|missing_keys|missing_parts)"/.test(lot.warning_tags) ||
    missingParts(descriptionText(lot.description)).length > 0 ||
    extractDescriptionMetadata(lot.description).warningTags.some(tag => tag !== 'no_shipping') ||
    /\b(?:defekt|trasig|untested|not working|as is|missing parts)\b/i.test(lot.title ?? '')
}

const catalogNumber = /\b(?=[a-z\d-]*\d)(?=[a-z\d-]*[a-z])[a-z\d]+(?:-[a-z\d]+)*\b/iu
const televisionModel = /\b(?=[a-z\d]*[a-z])(?=[a-z\d]*\d{2})[a-z\d]{4,}\b/giu
const numberedFamily = /\b(?:iphone|ipad|playstation|nintendo switch|google pixel|samsung galaxy|xbox series|tv|television)\b/iu

export function identity(lot: Lot, source: 'history' | 'auctionet' | 'tradera'): string | undefined {
  const title = lot.title?.trim().toLowerCase()
  const traderaBike = source === 'tradera' && lot.category_id === '010'
  if (!title || title.length > 150 || lot.regnr || (!traderaBike && (vehicleTitle.test(title) ||
    [lot.category_id, lot.leaf_category_id].some(id => id && excludedCategories.has(id))))) return
  const description = descriptionText(lot.description)
  const titleWithoutBrandConjunction = title.replace(/\b(?:villeroy\s*&\s*boch|carl hansen\s*&\s*søn)\b/g, 'brand')
  if (/^\d+\s|^(?:två|tre|fyra|fem|sex|sju|åtta|nio|tio|pair of|two|three|four|five)\s|[+&]|\d\s*\/\s*\d|\b(?:och|samt|and)\b/iu.test(titleWithoutBrandConjunction)
    || plural.test(title) || extras.test(title) || extras.test(description) || quantity.test(title) || quantity.test(description)
    || /^\s*(?:antal|quantity|qty)\s*[:=]?\s*(?:[2-9]|[1-9]\d+)\b/im.test(description)
    || standaloneAccessory.test(title) || accessory.test(title) || additions.test(description) || partDescription.test(description)
    || /\b(?:med|with|including|inkl(?:usive)?)\b/iu.test(title)) return

  const key = catalogText(title).replace(/^(?:mobiltelefon|smartphone|spelkonsol|games console|game console) /, '')
  if (!key || !/\p{L}/u.test(key)) return
  // Keep the entire normalized title and compare any variants or sizes the details disclose.
  const hardModels = [...(title + '\n' + description).matchAll(/\b(?:cfi[ -]?\d{4}[ab]?\b|(?:he[gd]|hac|hdh)[ -]?\d{3}\b(?:\s*\(?-\d{2}\)?)?)/gi)]
    .map(match => catalogText(match[0]).replace(/ /g, ''))
  const jewelry = lot.leaf_category_id === '1395598'
  const sizes = [...(title + '\n' + description).matchAll(/\b(\d+(?:[.,]\d+)?)\s*(gb|tb|tum|inch(?:es)?|["″”]|mm|cm|karat|gram|g)(?![\p{L}\p{N}])/giu)]
    .filter(match => jewelry || !/^(?:g|gram)$/i.test(match[2]))
    .map(match => match[1].replace(',', '.') + match[2].toLowerCase().replace(/^(?:["″”]|inch(?:es)?)$/, 'tum').replace(/^gram$/, 'g'))
  const modelLines = [...description.matchAll(/^(?:modell(?:nummer)?|model(?: number)?|typ)\s*:?\s+([^\n]{1,60})$/gim)]
    .map(match => match[1].match(catalogNumber)?.[0] ?? match[1].match(/^\d{2,8}$/)?.[0])
    .filter((entry): entry is string => Boolean(entry))
    .map(entry => catalogText(entry).replace(/ /g, ''))
  const variants = numberedFamily.test(key) ? [...description.matchAll(/\b(?:digital edition|disc edition|slim|oled|pro max)\b/gi)]
    .map(match => match[0].toLowerCase()) : []
  const tv = /\b(?:tv|television)\b/.test(key)
  const tvModels = tv ? [key, description.split('\n', 1)[0]].flatMap(text =>
    [...text.matchAll(televisionModel)].map(match => match[0].toLowerCase()).filter(model => !/^(?:\d{3,4}[ip]|\d+hz)$/.test(model))) : []
  const watch = lot.leaf_category_id === '1395597'
  const watchRef = watch ? description.match(/\b(?:referens(?:nummer|nr)?|reference(?: number)?|ref\.?)\s*[:.]?\s*([a-z\d][a-z\d.-]{3,})\b/i)?.[1]?.toLowerCase() : undefined
  const movement = watch ? (title + '\n' + description)
    .match(/\b(?:quartz|kvarts|automatic|automatisk|manual winding|mekanisk)\b/i)?.[0]?.toLowerCase() : undefined
  const watchDetails = [watchRef && /\d/.test(watchRef) ? 'ref ' + watchRef : undefined,
    movement?.replace('automatisk', 'automatic').replace('kvarts', 'quartz')]
    .filter((value): value is string => Boolean(value))
  const details = [...new Set([...hardModels, ...sizes, ...modelLines, ...variants, ...tvModels, ...watchDetails])].sort()
  if (/\b(?:playstation|nintendo switch)\b/.test(key) && !hardModels.length &&
    !/\b(?:slim|oled|lite|pro|digital|disc)\b/.test(key)) return
  if (tv && !tvModels.length && !modelLines.length) return
  if (jewelry && !sizes.some(size => /\dg$/.test(size)) &&
    !/\b(?:cartier|tiffany|georg jensen|efva attling|buccellati)\b/.test(key)) return

  const hasModel = key.split(' ').length >= 2 && (catalogNumber.test(key) || details.length > 0 ||
    (source === 'tradera' && /\b[a-z]{1,4} \d{2,4}\b/.test(key)) ||
    (numberedFamily.test(key) && (/\d/.test(key) || /\bxbox series [xs]\b/.test(key))))
  if (source !== 'auctionet' && !hasModel) return
  const missing = missingParts(description)
  if (source !== 'history' && missing.length) return
  return [key, ...details, ...missing.map(index => 'missing' + index)].join('|')
}

export function titleQuery(key: string) {
  return key.split('|', 1)[0]
}

export function historyFamily(lot: Lot): string {
  return lot.leaf_category_id ?? lot.category_id ?? ''
}
