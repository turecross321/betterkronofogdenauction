import { vehicleSearchName } from './vehicleName.ts'

const fuels = {
  petrol: /\b(?:bensin|mensin)\b/i,
  diesel: /\b(?:diesel|aiesel)\b/i,
  electric: /\b(?:el|elektricitet)\b/i,
  ethanol: /\b(?:etanol|e85)\b/i,
  methane: /\bmetangas\b/i,
  gas: /\b(?:gas|fordonsgas)\b/i,
  hybrid: /\b(?:elhybrid|hybrid)\b/i,
  plugInHybrid: /\bladdhybrid\b/i,
} as const

export type VehicleFuel = keyof typeof fuels
type Inspection = {
  status: 'inspectedThrough' | 'inspectedOn' | 'uninspected' | 'inspectionExempt' | 'inspectionFailed' | 'inspectionOrder'
  date: string | null
}

export interface VehicleDetails {
  kind: 'car' | 'other'
  searchName: string
  year: { value: number; source: 'model' | 'registration' } | null
  mileage: { value: number; uncertain: boolean } | null
  gearbox: 'automatic' | 'manual' | null
  fuel: VehicleFuel[]
  inspection: Inspection | null
  drivingBan: boolean
  keys: number | null
}

const carCategory = /^(?:personbil(?:ar)?(?:\s*(?:[/&]|och)\s*lätta? lastbil(?:ar)?)?|lätta? lastbil(?:ar)?)$/i
const otherCategory = /^(?:båtar|motorbåt|segelbåt|husvagn(?:ar)?(?: & husbilar)?|husbil|motorcyk(?:lar|el\b.*)|mopeder(?: & a-traktorer)?|a-traktorer|snöskot(?:er|rar)|fyrhjuling\/atv|lastbil & buss|släp(?: för tunga fordon)?|personbilssläp)$/i
const otherTitle = /^(?:lastbil(?:ssläp)?|bärgningsbil|terrängbil|buss|husbil|husvagn|villavagn|släpvagn|släp|båt|träbåt|segelbåt|motorbåt|(?:elektrisk )?motorcykel|mc|(?:el[ -]?)?moped|veteranmoped|a-traktor|traktor|snöskoter|fyrhjuling|atv|cf[ -]?moto cforce|bandgrävare|grävmaskin|hjullastare)(?=\s|$)/i
const carModelTitle = /^(?:BMW [1-8] Touring [1-8]\d{2}[dei]?|Audi [AQ]\d|Volvo (?:XC|[SCV])\d{2}|Ford Mustang(?: GT)?|Tesla Model [3SXY])$/i

const yearPattern = /\b(?:18|19|20)\d{2}\b/
const datePattern = /\b\d{4}-?\d{2}-\d{2}\b/
const firstRegistration = /^(?:första gång(?:en)? (?:i trafik|registrerad)|datum i trafik första gång(?:en)?|i trafik första gång(?:en)?|första registreringsdatum|(?:enligt uppgift )?registrerad första gång(?:en)?)\b/i

function modelYear(lines: string[]): VehicleDetails['year'] {
  const explicit = lines.filter(line => /^årsmodell\b/i.test(line)).map(line => line.match(yearPattern)?.[0]).find(Boolean)
  if (explicit) return { value: Number(explicit), source: 'model' }
  const registrations = lines.filter(line => firstRegistration.test(line) || /^tidigare\s+reg/i.test(line))
  const earlier = registrations.filter(line => /tidigare\s+(?:reg|redistr)|\bi utlandet\b/i.test(line))
  const sources = earlier.length ? earlier : registrations.filter(line => !/\bSverige\b/i.test(line))
  const years = sources.flatMap(line => {
    const date = inspectionDate(line)
    return date && yearPattern.test(date) ? [Number(date.slice(0, 4))] : []
  })
  return years.length ? { value: Math.min(...years), source: 'registration' } : null
}

const mileageLabel = /^(?:avläst\s+)?mätarställning\b\s*[:=]?\s*/i
const unreadable = /^(?:okänd|okänt|otydlig[ta]?|saknas|(?:(?:är|har) )?(?:inte|ej) (?:avläst|avläsbar|kunnat|gått att|varit möjlig)|kan inte avläsas|fungerar ej)\b|\bpixelfel\b|\bmätarställning fungerar ej\b/i

function mileage(lines: string[]): VehicleDetails['mileage'] {
  const readings = lines.filter(line => mileageLabel.test(line)).map(line => line.replace(mileageLabel, ''))
  if (readings.some(line => unreadable.test(line))) return null
  for (const line of readings) {
    const reading = line
      .replace(/^vid (?:senaste )?besiktning(?:stillfället)?\s+\d{3,4}-\d{2}-\d{2}\s*(?:var\b|[;:])?\s*/i, '')
      .replace(/^(?:var|cirka|ca\.?|ungefär)\s+/i, '')
      .replace(/^\d+\s*(?:h|tim(?:mar?)?)(?:\s*,?\s*\d+\s*min)?\s*\/\s*/i, '')
    const match = /^(\d+(?:[ ,.'’]\d+)*)(?![\d*])/.exec(reading)
    if (!match || !/^\d+(?:[ ,.'’]\d{3})*(?:[,.]\d{1,2})?$/.test(match[1])) continue
    const rest = reading.slice(match[0].length)
    if (/^\s*(?:[\d*]|(?:h|tim(?:mar?)?|m|min(?:uter)?)\b)/i.test(rest)) continue
    const decimal = /[,.](\d{1,2})$/.exec(match[1])
    const whole = (decimal ? match[1].slice(0, decimal.index) : match[1]).replace(/[^\d]/g, '')
    const value = Number(decimal ? `${whole}.${decimal[1]}` : whole)
    const unit = /^\s*\(?\s*(miles?|mil|km|kilometer)\b/i.exec(rest)?.[1]?.toLowerCase()
    const uncertain = /(?:oklart|osäkert|sannolikt|bedöms).{0,55}\b(?:mil|miles?|km|kilometer)\b/i.test(rest)
      || (!unit && lines.some(text => /^importerad\b/i.test(text)))
    if (uncertain) return { value, uncertain }
    const factor = unit === 'mile' || unit === 'miles' ? 0.1609344 : unit === 'km' || unit === 'kilometer' ? 0.1 : 1
    return { value: Math.round(value * factor * 10) / 10, uncertain }
  }
  return null
}

function gearbox(lines: string[]): VehicleDetails['gearbox'] {
  for (const line of lines) {
    if (/^variatordrift[. ]*$/i.test(line)) return 'automatic'
    const match = /^växellåda(?:\s*[:=]\s*|\s+)(a+utomat(?:isk)?|manuell|variomatic)\b(.*)$/i.exec(line)
      ?? /^(a+utomat(?:isk)?|manuell|variomatic)(?:\s+växellåda(.*)|$)/i.exec(line)
    if (!match || /^\s*(?:är|har|fungerar|läcker|låser|trasig|defekt)\b/i.test(match[2] ?? '')) continue
    return /^manuell$/i.test(match[1]) ? 'manual' : 'automatic'
  }
  return null
}

function inspectionDate(line: string): string | null {
  const value = line.match(datePattern)?.[0]?.replace(/^(\d{4})(\d{2})-/, '$1-$2')
  if (!value) return null
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value ? value : null
}

function inspection(lines: string[]): Inspection | null {
  if (lines.some(line => /besikt(?:ikt)?ningsbefriad\b/i.test(line))) return { status: 'inspectionExempt', date: null }
  const uninspected = lines.find(line => /^obesikt(?:ig)?(?:ad|agade)\b/i.test(line))
  if (uninspected) return { status: 'uninspected', date: inspectionDate(uninspected) }
  const failed = lines.find(line => /^besiktning\b.*\bej godkänd\b/i.test(line))
  if (failed) return { status: 'inspectionFailed', date: inspectionDate(failed) }
  const through = lines.find(line => /^(?:besikt(?:ig)?ad\s+till?|senast godkända (?:kontroll)?besiktning\s+gäll(?:er|de)\s+till)\b/i.test(line))
  const checked = lines.find(line => /^besikt(?:ig)?ad\s+\d/i.test(line))
  if (checked && /\bmed föreläggande\b/i.test(checked)) return { status: 'inspectionOrder', date: inspectionDate(checked) }
  if (through) return { status: 'inspectedThrough', date: inspectionDate(through) }
  return checked ? { status: 'inspectedOn', date: inspectionDate(checked) } : null
}

const keyCounts: Record<string, number> = { en: 1, ett: 1, två: 2, tre: 3, fyra: 4, fem: 5 }
function numberOfKeys(lines: string[]): number | null {
  for (const line of lines) {
    if (/^(?:inga nycklar|nyck(?:lar|el) saknas)\b/i.test(line)) return 0
    const match = /^(?:(?:antal nycklar)\s*:?\s*(\d+)|(\d+|en|ett|två|tre|fyra|fem)\s+nyck(?:lar|el(?:kort)?)\b)/i.exec(line)
    if (match) return match[1] ? Number(match[1]) : keyCounts[match[2].toLowerCase()] ?? Number(match[2])
  }
  return null
}

export function extractVehicleDetails(
  title: string | null, description: string | null, categories: readonly (string | null)[], regnr: string | null = null,
): VehicleDetails | null {
  const name = title?.trim() ?? ''
  const lines = (description ?? '').normalize('NFC').split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  const vehicleType = lines.find(line => /^(?:fordonsslag|fordonstyp)\b/i.test(line))
    ?.replace(/^(?:fordonsslag|fordonstyp)\s*[:=]?\s*/i, '')
  const categoryNames = [...categories, vehicleType].flatMap(value => value ? [value.trim()] : [])
  const other = otherTitle.test(name) || categoryNames.some(category => otherCategory.test(category))
  const car = !other && (categoryNames.some(category => carCategory.test(category)) ||
    /^(?:personbil|lätt lastbil)\s+/i.test(name) || (!categoryNames.length && carModelTitle.test(name)))
  if (!other && !car && !(lines.some(line => firstRegistration.test(line)) &&
    lines.some(line => /^(?:chassinummer|registreringsnummer)\b/i.test(line)))) return null

  const fuelLine = lines.map(line => /^drivmedel(?:\s*[:=]\s*|\s+)(.+)$/i.exec(line)?.[1]).find(Boolean)
  return {
    kind: car ? 'car' : 'other',
    searchName: vehicleSearchName(name, lines, regnr),
    year: modelYear(lines),
    mileage: mileage(lines),
    gearbox: gearbox(lines),
    fuel: fuelLine ? (Object.keys(fuels) as VehicleFuel[]).filter(fuel => fuels[fuel].test(fuelLine)) : [],
    inspection: inspection(lines),
    drivingBan: lines.some(line => /\bkörförbud\b/i.test(line) && !/\b(?:inget|inte|utan|ej|upphävt)\b.{0,25}\bkörförbud\b|\bkörförbud\b.{0,25}\bupphävt\b/i.test(line)),
    keys: numberOfKeys(lines),
  }
}
