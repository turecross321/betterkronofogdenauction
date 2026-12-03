import { isSwedishPlate } from './links.ts'

const makes = [
  'Audi', 'BMW', 'Buick', 'Cadillac', 'Chevrolet', 'Chrysler', 'Dacia', 'Dodge', 'Fiat', 'GMC', 'Honda', 'Hyundai',
  'Iveco', 'Jaguar', 'Jeep', 'Kia', 'Lexus', 'Lincoln', 'Maserati', 'Mazda', 'MG', 'Mini', 'Mitsubishi', 'Nissan',
  'Opel', 'Plymouth', 'Pontiac', 'Porsche', 'RAM', 'Rambler', 'Renault', 'Saab', 'Scania', 'Seat', 'Subaru',
  'Suzuki', 'Tesla', 'Toyota', 'Volvo', 'Ducati', 'Kawasaki', 'Kymco', 'Polaris', 'Triumph', 'Yamaha',
].map(make => [make, make] as const)
makes.push(
  ['Citroën', 'Citro[ëe]n'], ['Ford', 'Forde?'], ['Land Rover', 'Land[- ]Rover'],
  ['Mercedes-Benz', 'Mercedes(?:[- ]Benz)?'], ['Peugeot', 'Peugeot|Peugot'],
  ['Skoda', '[SŠ]koda'], ['Volkswagen', 'Volkswagen|VW'],
  ['Can-Am', 'Can[- ]Am'], ['CFMoto', 'CF[- ]?Moto'], ['Harley-Davidson', 'Harley[- ]Davidson'],
)
const makePatterns = makes.map(([make, aliases]) => [make, new RegExp(`^(?:${aliases})(?=\\s|$)`, 'i')] as const)
const typePrefix = /^(?:personbil|lätt lastbil|lastbil(?:ssläp)?|bärgningsbil|terrängbil|husbil|husvagn|släpvagn|släp|båt|träbåt|(?:elektrisk )?motorcykel|mc|(?:el[ -]?)?moped|veteranmoped|a-traktor|traktor|snöskoter|fyrhjuling|atv|bandgrävare|grävmaskin|hjullastare)\s+/i
const trailingMetadata = /(?:[\s,;()|–—-]+)(?:(?:18|19|20)\d{2}|\d{2,4}\s*(?:hk|hp|ps|kw)|(?:[4-9]HP\d{2,3}|(?:DQ|DL)\d{3}|[4-9]\s*(?:AT|MT|DCT)|[4-9][ -]?(?:växlad|speed))|(?:DSG|S[- ]?tronic|Tiptronic|Multitronic|Geartronic|Steptronic|PowerShift|CVT|DCT|PDK|Automat(?:ic|isk)?|Manuell|Manual))[\s,;()|–—-]*$/i

function findMake(name: string) {
  for (const [make, pattern] of makePatterns) {
    const match = pattern.exec(name)
    if (match) return { make, model: name.slice(match[0].length).trim() }
  }
  return null
}

function stripPlates(name: string, regnr: string | null): string {
  if (isSwedishPlate(regnr)) {
    name = name.replace(new RegExp(`\\b${regnr.slice(0, 3)}[ -]?${regnr.slice(3)}\\b`, 'gi'), ' ')
  }
  return name
    .replace(/\(\s*[A-Z]{3}[ -]?\d{2}[A-Z0-9]\s*\)/gi, ' ')
    .replace(/\b(?:reg(?:istrerings)?\s*\.?\s*(?:nr\.?|nummer))\s*[:.]?\s*[A-Z]{3}[ -]?\d{2}[A-Z0-9]\b/gi, ' ')
    .replace(/(\S.*\S)\s+([A-Z]{3}[ -]?\d{2}[A-Z0-9])(?=\s*$|[,)])/gi, (match, prefix: string, plate: string) => {
      // Some model names look like plates, including Mercedes Benz CLA 220.
      if (!/\s/.test(prefix) || findMake(prefix)?.model === '' || /^(?:CLK|CLA|GLC|GLE|GLK|CLS|GLS|RAV)\s/i.test(plate)) return match
      return prefix
    })
}

export function cleanVehicleName(value: string, regnr: string | null = null): string {
  let name = stripPlates(value.normalize('NFC'), regnr)
    .replace(/\b(?:utlandsregistrerad|utländskregistrerad|importerad|svenskregistrerad|reparationsobjekt|reservdelsobjekt)\b/gi, ' ')
    .replace(/\s+(?:med|märkt|ombyggd|lackfärg|färg)\s+.*$/i, '')
    .replace(/(?<!\p{L})(?:svart|vit|grå|silver(?:färgad)?|röd|blå|grön|gul|brun|beige|orange|black|white|grey|gray|red|blue|green)(?!\p{L})/giu, ' ')
    .replace(/^\s*[^\p{L}\p{N}]+/u, '').trim()
    .replace(typePrefix, '').replace(/^R\.?I\.?B\.?\s+/i, '')
  // Headings can end in several consecutive specs, such as "S tronic, 140hk, 2010".
  while (trailingMetadata.test(name)) name = name.replace(trailingMetadata, '')
  return name.replace(/(\d),(?=\d)/g, '$1.').replace(/[^\p{L}\p{N}.\s-]/gu, ' ')
    .replace(/(^|\s)[.-]+(?=\s|$)/g, '$1').replace(/^[\s.-]+|[\s.-]+$/g, '').replace(/\s+/g, ' ')
}

export function vehicleSearchName(title: string, lines: string[], regnr: string | null): string {
  let name = cleanVehicleName(title, regnr)
  if (/^moped$/i.test(name) && /^moped märkt\s+/i.test(lines[0] ?? '')) {
    name = cleanVehicleName(lines[0].replace(/^moped märkt\s+/i, ''), regnr)
  }
  let identity = findMake(name)
  const makeLabel = /^(?:fabrikat|märke)(?:\s*[:=]\s*|\s+)/i
  const modelLabel = /^modell(?:\s*[:=]\s*|\s+)/i
  const statedMake = lines.find(line => makeLabel.test(line))?.replace(makeLabel, '')
  const statedModel = lines.find(line => modelLabel.test(line))?.replace(modelLabel, '')
  const listedIdentity = !identity && name ? lines.map(findMake)
    .find(value => value && (value.model.toLowerCase() + ' ').startsWith(name.toLowerCase() + ' ')) : null
  const descriptionMake = statedMake ?? listedIdentity?.make
  if (!identity && descriptionMake && descriptionMake.length <= 35) {
    const make = findMake(descriptionMake)?.make ?? cleanVehicleName(descriptionMake)
    identity = { make, model: name }
  }
  if (!identity && /^Passat\b/i.test(name)) identity = { make: 'Volkswagen', model: name }
  if (!identity && /^Range Rover\b/i.test(name)) identity = { make: 'Land Rover', model: name }
  if (identity) {
    const model = identity.model || (statedModel && cleanVehicleName(statedModel, regnr)) || ''
    const spelledModel = findMake(model)?.model ?? model
    name = [identity.make, spelledModel].filter(Boolean).join(' ')
  }
  return name.replace(/\bSportsback\b/gi, 'Sportback')
    .replace(/\bSport Sourer\b/gi, 'Sports Tourer')
    .replace(/\bFord F[ -]?150\b/gi, 'Ford F-150')
    .replace(/\bHarley Davidsson\b/gi, 'Harley-Davidson')
    .replace(/\bToyota RAV\s*4\b/gi, 'Toyota RAV4')
    .replace(/\bHyundai I(?=\d)/gi, 'Hyundai i')
    .replace(/\bKia Sportage\b/gi, 'Kia Sportage')
    .replace(/\bFord S-Max\b/gi, 'Ford S-Max')
    .replace(/\bBuick Elektra\b/gi, 'Buick Electra')
    .replace(/\bPontiac Transam\b/gi, 'Pontiac Trans Am')
    .replace(/\bBMW Alpina\b/gi, 'BMW Alpina')
    .replace(/^(TB \d+) Takeuchi$/i, 'Takeuchi $1')
}
