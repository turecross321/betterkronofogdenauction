import { catalogText, identity, type Lot } from './matching.ts'
import type { TraderaCategory } from './traderaCategories.ts'

type Rule = [category: TraderaCategory, title: RegExp]
const laptops: Rule[] = [['laptop', /\b(?:macbook|thinkpad|elitebook|probook|latitude|ideapad|vivobook|zenbook|surface laptop)\b/]]
const console: Rule[] = [
  ['ps5', /^playstation 5\b/],
  ['xbox', /^xbox series [xs]\b/],
  ['switch2', /^nintendo switch 2\b/],
  ['switch', /^nintendo switch\b/],
]
const tools: Rule[] = [
  ['driver', /^(?:skruvdragare|mutterdragare|slagskruvdragare)\b/],
  ['hammerDrill', /^borrhammare\b/],
  ['drill', /^borrmaskin\b/],
  ['saw', /^(?:cirkelsåg|sticksåg|kapsåg|sänksåg|bordssåg)\b/],
  ['chainsaw', /^motorsåg\b/],
  ['grinder', /^vinkelslip\b/],
  ['generator', /^(?:elverk|generator)\b/],
]
const electricBike: Rule[] = [['electricBike', /^(?:elcykel|elektrisk (?:cykel|mountainbike))\b/]]
const glass: Rule[] = [
  ['orrefors', /\borrefors\b/], ['kostaBoda', /\bkosta boda\b/],
  ['iittala', /\biittala\b/], ['målerås', /\bmålerås\b/],
]
const audio: Rule[] = [
  ['surroundAmp', /^(?:surroundförstärkare|sourroundförstärkare|av receiver)\b/],
  ['stereoAmp', /^(?:stereoförstärkare|förstärkare)\b/],
  ['wirelessSpeaker', /\b(?:bluetooth högtalare|trådlös högtalare)\b/],
  ['subwoofer', /^subwoofer\b/],
  ['speaker', /^(?:högtalare|stereohögtalare|golvhögtalare)\b/],
]
const byKfmLeaf: Record<string, Rule[]> = {
  '1395582': [['iphone', /^iphone \d/], ['android', /^(?:samsung galaxy [as]\s*\d|google pixel \d)/]],
  '1481604': [['ipad', /^ipad\b/]],
  '1395575': console, '1395576': [...console, ...laptops], '1481602': console,
  '1395580': [['tv', /\b(?:tv|television)\b/]],
  '1395573': [['desktop', /\b(?:mac mini|imac|optiplex|thinkcentre|elitedesk|prodesk)\b/]],
  '1395578': [
    ['systemCamera', /\b(?:canon eos|nikon (?:d\d{2,4}|z\s*\d{1,2})|sony (?:alpha|a\d{3,4})|fujifilm x\b|lumix g)\b|^systemkamera\b/],
    ['compactCamera', /\b(?:powershot|coolpix|cyber shot|lumix tz\d|ricoh gr)\b/],
    ['actionCamera', /\b(?:gopro hero|dji osmo action|insta360 ace)\b/],
  ],
  '1395579': audio, '1395581': audio,
  '1395596': tools,
  '1481951': [tools[6]], '1481952': [tools[6]],
  '1481598': electricBike, '1395585': electricBike, '1395586': electricBike,
  '1481595': [['mountainBike', /^(?:mountainbike|mtb)\b/]],
  '1481596': [['gravelBike', /^gravelcykel\b/], ['roadBike', /^(?:racer|racercykel|landsvägscykel)\b/]],
  '1395599': [['handbag', /\b(?:louis vuitton|chanel|hermès|prada|gucci|mulberry|celine|goyard)\b/]],
  '1481835': [['armchair', /^fåtölj\b/], ['sofa', /^soffa\b/]],
  '1395594': glass, '1395595': glass,
}

export function matchTradera(lot: Lot): { category: TraderaCategory; query: string } | undefined {
  const leaf = lot.leaf_category_id ?? ''
  const rules = byKfmLeaf[leaf] ?? (lot.category_id === '011' ? laptops : undefined)
  if (!rules && leaf !== '1395597' && leaf !== '1395598') return
  const key = identity(lot, 'tradera')
  if (!key) return
  const [title, ...details] = key.split('|')
  const description = (lot.description ?? '').slice(0, 1000)
  let category = rules?.find(([, pattern]) => pattern.test(title))?.[0]
  let query = title
  if (leaf === '1395597') {
    const movement = details.find(detail => /^(?:quartz|automatic|mekanisk|manual winding)$/.test(detail))
    if (!movement || !details.some(detail => detail.startsWith('ref '))) return
    category = movement === 'quartz' ? 'quartz' : movement === 'automatic' ? 'automatic' : 'mechanical'
  } else if (leaf === '1395598') {
    const weight = details.find(detail => /^\d+(?:\.\d+)?g$/.test(detail))
    const karat = (title + '\n' + description).match(/\b(8|9|10|14|18|20|21|22|23|24)\s*(?:k|karat)\b/i)
    if (!karat || !weight) return
    category = /\b(?:guldring|myntring|ring)\b/.test(title) ? 'rings'
      : /\b(?:armlänk|kedjearmband)\b/.test(title) ? 'bracelet'
      : /\b(?:guldhalsband|guldkedja|halskedja)\b/.test(title) ? 'chain'
      : /\b(?:hängsmycke|hänge)\b/.test(title) ? 'pendant'
      : /\börhängen\b/.test(title) ? 'earrings' : undefined
    query = title + (title.includes(karat[1] + 'k') ? '' : ' ' + karat[1] + 'K') + ' ' + weight
  } else {
    const model = description.match(/^\s*(?:modell(?:nummer)?|model|typ)\s*:?[ \t]+([^\n]{2,36})$/im)?.[1]
    const makerLine = description.split('\n').slice(0, 4)
      .map(line => catalogText(line)).find(line => line.length < 60 && /\b(?:fh\d{2,4}|domane al\s*\d|defy advanced\s*\d|honda (?:em|eu)\s*\d{2,4})\b/.test(line))
    const namedModel = model ? catalogText(model) : makerLine
    const modelInTitle = /\b(?=[a-z\d]*[a-z])(?=[a-z\d]*\d)[a-z\d]{3,}\b|\b[a-z]{1,4} \d{2,4}\b/.test(title)
      || /\b(?:canon eos r[35678]|nikon z ?[5-9]|macbook(?: air| pro)? m[1-9])\b/.test(title)
    if (category === 'handbag' && (!namedModel || !/\b(?:keepall|speedy|neverfull|alma|classic flap|bayswater|saffiano|saddle)\b/.test(namedModel + ' ' + title))) return
    if (category === 'armchair' || category === 'sofa') {
      if (!/\b(?:101 copenhagen|carl hansen|fritz hansen|vitra|cassina|arne jacobsen|svenskt tenn|dux)\b/.test(title) || !namedModel) return
    }
    if (category === 'electricBike' || category === 'mountainBike' || category === 'roadBike' || category === 'gravelBike') {
      if (!namedModel && !modelInTitle && !/\b(?:3t strada|trek domane|specialized tarmac)\b/.test(title)) return
    }
    if (category && glass.some(([name]) => name === category) &&
      (!/^(?:vas|skål|glasvas|glasskulptur|glasfat)\b/.test(title) || (!modelInTitle && !namedModel))) return
    if (category && (category === 'laptop' || category === 'desktop' || tools.some(([name]) => name === category)
      || rules === audio || leaf === '1395578') &&
      !modelInTitle && !namedModel && !details.some(detail => /^[a-z]+\d+[a-z\d]*$/.test(detail))) return
    if (namedModel && !title.includes(namedModel)) query += ' ' + namedModel
  }
  if (leaf !== '1395598') {
    // Keep model, capacity and watch references. Omit generic dimensions from the pricing text.
    const specs = details.filter(detail => !/\d(?:cm|mm)$/.test(detail) &&
      !query.replaceAll(' ', '').includes(detail.replaceAll(' ', '')))
    if (specs.length) query += ' ' + specs.join(' ')
  }
  return category && query.length >= 3 && query.length <= 100 ? { category, query } : undefined
}
