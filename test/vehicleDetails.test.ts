import { expect, it } from 'vitest'
import { blocketCarUrl, marketplaceLinks, TRANSPORTSTYRELSEN_URL } from '../src/shared/links'
import { extractVehicleDetails } from '../src/shared/vehicleDetails'
import { cleanVehicleName } from '../src/shared/vehicleName'

const car = (title: string, description: string, plate: string | null = null) =>
  extractVehicleDetails(title, description, ['Personbil/lätt lastbil', 'Personbil'], plate)!

it('keeps the Mustang model year ahead of the import year and reads the saved vehicle facts', () => {
  const details = car('Ford Mustang', `En nyckel
Drivmedel bensin
Växellåda automat
Avläst mätarställning 16 351 mil
Årsmodell 2010
Importerad
Första gången i trafik tidigare registrering 2010-01-01
Första gången i trafik i Sverige 2016-10-20
Besiktigad till 2027-11-30`)
  expect(details).toMatchObject({
    kind: 'car', searchName: 'Ford Mustang', year: { value: 2010, source: 'model' },
    mileage: { value: 16_351, uncertain: false }, gearbox: 'automatic', fuel: ['petrol'],
    inspection: { status: 'inspectedThrough', date: '2027-11-30' }, drivingBan: false, keys: 1,
  })
  expect(new URL(blocketCarUrl(details.searchName, details.year!.value)).searchParams)
    .toEqual(new URLSearchParams({ q: 'Ford Mustang', year_from: '2009', year_to: '2011' }))
})

it('uses earlier foreign registration and retains an uncertain reading without converting it', () => {
  const details = car('Ford Mustang GT', `En nyckel
Avläst mätarställning 52158, oklart om det är mil eller miles.
Datum i trafik första gång (i Sverige) 2005-09-29
Datum i trafik första gång (tidigare reg.) 2005-01-01
Obesiktigad sedan 2023-12-01, körförbud.`)
  expect(details).toMatchObject({
    year: { value: 2005, source: 'registration' }, mileage: { value: 52_158, uncertain: true },
    inspection: { status: 'uninspected', date: '2023-12-01' }, drivingBan: true, keys: 1,
  })
  expect(car('Chrysler Crossfire', 'Första gången i trafik i Sverige 2017-01-24').year).toBeNull()
})

it.each([
  ['Avläst mätarställning 29 229 mil', 29_229],
  ['Avläst mätarställning 29229', 29_229],
  ['Avläst mätarställning 29,229 mil', 29_229],
  ['Avläst mätarställning: 2921,6 km', 292.2],
  ['Avläst mätarställning 69100 miles', 11_120.6],
  ['Avläst mätarställning 3h,27 min/234 km', 23.4],
  ['Avläst mätarställning 327 timmar', null],
  ['Mätarställning vid besiktning 2025-10-20 var 15 445 mil', 15_445],
  ['Avläst mätarställning 3 999 mil. Besiktningsuppgifter saknas', 3_999],
  ['Mätarställning Okänt (otydligt) Vid besiktning 2018-08-20 registrerades vägmätarställningen 8393', null],
  ['Avläst mätarställning 25 3*80 mil (pixelfel display)', null],
] as const)('reads mileage from %s', (line, value) => {
  expect(car('Seat Altea XL', line).mileage?.value ?? null).toBe(value)
})

it('reads gearbox and inspection variants and skips equipment or fault sentences', () => {
  const details = car('Volkswagen Passat', `Växellådan och tändningslåset är trasigt
Låg drivmedelnivå
Drivmedel bensin/metangas
Automatisk växellåda
Senast godkända kontrollbesiktning gällde till och med 2028-09-30
Två nycklar (en fungerar inte)`)
  expect(details).toMatchObject({
    gearbox: 'automatic', fuel: ['petrol', 'methane'], keys: 2,
    inspection: { status: 'inspectedThrough', date: '2028-09-30' },
  })
  expect(car('Kia Niro', 'Växellåda Aautomat').gearbox).toBe('automatic')
  expect(car('Volvo V70', 'Växellåda manuell (det ser ut som automat)').gearbox).toBe('manual')
  expect(car('Audi A4', 'Växellåda automat är trasig\nLåg drivmedelnivå\nNyckel till takbox saknas'))
    .toMatchObject({ gearbox: null, fuel: [], keys: null })
  expect(extractVehicleDetails('Såg', 'Motor 5 hk\nDrivmedel bensin\nÅrsmodell 1999', ['Trädgårdsmaskiner'])).toBeNull()
})

it('keeps trailers, motorcycles and boats on broad marketplace searches', () => {
  expect(extractVehicleDetails('Släpvagn Wiola', 'Obesiktigad sedan 2026-09-30', ['Släp', 'Personbilssläp']))
    .toMatchObject({ kind: 'other', searchName: 'Wiola' })
  expect(extractVehicleDetails('Mc Suzuki GSX-R1000R', null, ['Motorcyklar']))
    .toMatchObject({ kind: 'other', searchName: 'Suzuki GSX-R1000R' })
  expect(extractVehicleDetails('Nimbus 3003', 'Volvo Penta dieselmotor', ['Båtar', 'Motorbåt']))
    .toMatchObject({ kind: 'other', searchName: 'Nimbus 3003' })
  expect(extractVehicleDetails('VW Caddy', null, ['Lätt lastbil'])?.kind).toBe('car')
  expect(marketplaceLinks('Wiola', 'en', false, 2022)[1][1])
    .toBe('https://www.blocket.se/annonser/hela_sverige?q=Wiola')
  expect([...new URL(blocketCarUrl('BMW 5 Touring 525d', null)).searchParams.keys()]).toEqual(['q'])
})

it('normalizes search names and uses one query across all marketplaces', () => {
  expect(car('VOLVO XC90, blå ABC123 med takbox', '', 'ABC123').searchName).toBe('Volvo XC90')
  expect(car('Mercedes Benz CLA 220', '').searchName).toBe('Mercedes-Benz CLA 220')
  expect(car('Golf TSi', 'Fabrikat:Volkswagen').searchName).toBe('Volkswagen Golf TSi')
  expect(car('Passat Alltrack 2.0 Tdi 4-motion', '').searchName).toBe('Volkswagen Passat Alltrack 2.0 Tdi 4-motion')
  const pasted = cleanVehicleName('Audi A3 Sportback 2.0 TDI S tronic, 140hk, 2010')
  expect(pasted).toBe('Audi A3 Sportback 2.0 TDI')
  for (const [label, href] of marketplaceLinks(pasted, 'en', true, 2010)) {
    expect(new URL(href).searchParams.get(label === 'prisjakt' ? 'search' : 'q')).toBe(pasted)
  }
  expect(TRANSPORTSTYRELSEN_URL).toBe('https://fordon-fu-regnr.transportstyrelsen.se/')
})
