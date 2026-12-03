// IDs and exact names checked against the Tradera export. A parent disambiguates repeated leaf names.
export const traderaCategories = {
  iphone: [340186, 'iPhone iOS'],
  android: [260103, 'Android', 'Mobiltelefoner'],
  ipad: [342496, 'iPad'],
  ps5: [1000006, 'PS5 konsoler'],
  xbox: [1000028, 'Series X|S konsoler'],
  switch: [344629, 'Switch konsoler'],
  switch2: [1001369, 'Switch 2 konsoler'],
  automatic: [1000985, 'Automatiska klockor'],
  mechanical: [1000984, 'Mekaniska klockor'],
  quartz: [1902, 'Quartzklockor'],
  tv: [170703, 'TV-apparater'],
  laptop: [302393, 'Laptops'],
  desktop: [1202, 'Stationära datorer'],
  systemCamera: [302953, 'Digitala systemkameror'],
  compactCamera: [342564, 'Digitala kompaktkameror'],
  actionCamera: [1000208, 'Actionkameror'],
  speaker: [170301, 'Stereohögtalare'],
  wirelessSpeaker: [344486, 'Trådlösa', 'Högtalare'],
  subwoofer: [170303, 'Subwoofer'],
  stereoAmp: [170613, 'Stereoförstärkare'],
  surroundAmp: [170203, 'Surroundförstärkare'],
  driver: [302432, 'Skruv- & mutterdragare'],
  drill: [301790, 'Borrmaskiner'],
  hammerDrill: [343321, 'Borrhammare'],
  saw: [301792, 'Maskinsågar'],
  chainsaw: [1000239, 'Motorsåg'],
  grinder: [343322, 'Vinkelslipar'],
  generator: [343326, 'Generatorer & elverk'],
  electricBike: [343948, 'Elcyklar'],
  mountainBike: [343698, 'Mountainbikes'],
  roadBike: [1001304, 'Racer- & landsvägscyklar'],
  gravelBike: [1001303, 'Gravel- & crosscyklar'],
  handbag: [302664, 'Handväskor'],
  armchair: [302538, 'Fåtöljer', 'Vardagsrum'],
  sofa: [302537, 'Soffor', 'Vardagsrum'],
  orrefors: [301937, 'Orrefors', 'Konstglas signerat'],
  kostaBoda: [301938, 'Kosta Boda', 'Konstglas signerat'],
  iittala: [301940, 'Iittala', 'Konstglas signerat'],
  målerås: [301943, 'Målerås', 'Konstglas signerat'],
  rings: [240504, 'Övriga ringar'],
  chain: [341834, 'Kedjor & länkar', 'Halsband'],
  bracelet: [341832, 'Kedjearmband'],
  pendant: [240405, 'Övriga hängen'],
  earrings: [240604, 'Övriga örhängen'],
} as const

export type TraderaCategory = keyof typeof traderaCategories
type LeafDefinition = readonly [id: number, name: string, parent?: string]
export type TraderaLeaves = Partial<Record<TraderaCategory, number>>
const definitions = Object.entries(traderaCategories) as [TraderaCategory, LeafDefinition][]
const byName = new Map<string, typeof definitions>()
for (const entry of definitions) {
  const name = entry[1][1]
  const matches = byName.get(name) ?? []
  matches.push(entry)
  byName.set(name, matches)
}
export const verifiedTraderaLeaves: TraderaLeaves = Object.fromEntries(definitions.map(([key, leaf]) => [key, leaf[0]]))

interface Node { id?: number; name?: string; childCategories?: unknown }

export function traderaLeaves(body: unknown): TraderaLeaves {
  if (!Array.isArray(body) || !body.length) throw new Error('Invalid Tradera category tree')
  const found: TraderaLeaves = {}
  const seen = new Set<TraderaCategory>()
  // Skip normalisation and path construction for the thousands of unrelated leaves.
  const levels: { nodes: unknown[]; offset: number; parent?: string }[] = [{ nodes: body, offset: 0 }]
  let visited = 0
  while (levels.length) {
    const level = levels[levels.length - 1]
    if (level.offset === level.nodes.length) { levels.pop(); continue }
    if (++visited > 10_000 || levels.length > 32) throw new Error('Oversized Tradera category tree')
    const node = level.nodes[level.offset++] as Node | null
    if (!node || typeof node.name !== 'string') continue
    const children = node.childCategories
    if (Array.isArray(children) && children.length) {
      levels.push({ nodes: children, offset: 0, parent: node.name })
      continue
    }
    if (children != null && !Array.isArray(children)) continue
    const definitions = byName.get(node.name)
    if (!definitions) continue
    for (const [key, [id, , parent]] of definitions) {
      if (parent && level.parent !== parent) continue
      if (seen.has(key)) delete found[key]
      else if (node.id === id) found[key] = id
      seen.add(key)
    }
  }
  if (!Object.keys(found).length) throw new Error('Tradera leaf categories changed')
  return found
}
