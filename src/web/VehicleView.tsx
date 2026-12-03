import { useState, useSyncExternalStore, type MouseEvent } from 'react'
import type { FeedItem } from '../shared/feed'
import { blocketCarUrl, carInfoUrl, TRANSPORTSTYRELSEN_URL } from '../shared/links'
import type { VehicleDetails } from '../shared/vehicleDetails'
import type { Locale, Message } from './i18n'
import { readLocal, writeLocal } from './navigation'

const nameChanged = 'vehicle-search-name'
const nameKey = (id: number) => `auction-vehicle-name:${id}`

export function readVehicleName(id: number): string | null {
  const value = readLocal<unknown>(nameKey(id), null)
  return typeof value === 'string' && value.trim() ? value : null
}

export function saveVehicleName(id: number, name: string | null) {
  writeLocal(nameKey(id), name)
  window.dispatchEvent(new Event(nameChanged))
}

function subscribeName(listener: () => void) {
  window.addEventListener(nameChanged, listener)
  window.addEventListener('storage', listener)
  return () => {
    window.removeEventListener(nameChanged, listener)
    window.removeEventListener('storage', listener)
  }
}

export function CarInfoButton({ plate }: { plate: FeedItem['regnr'] }) {
  const url = carInfoUrl(plate)
  return url && <a className="car-info" href={url} target="_blank" rel="noreferrer">
    <strong>{plate}</strong> <span>car.info ↗</span>
  </a>
}

export function CarBlocketButton({ name, year }: { name: string; year: number | null }) {
  return name && <a className="car-info blocket-car" href={blocketCarUrl(name, year)} target="_blank" rel="noreferrer">Blocket ↗</a>
}

function CardBlocketButton({ id, vehicle }: { id: number; vehicle: VehicleDetails }) {
  const saved = useSyncExternalStore(subscribeName, () => readVehicleName(id), () => null)
  return <CarBlocketButton name={saved ?? vehicle.searchName} year={vehicle.year?.value ?? null} />
}

export function CardVehicleActions({ item }: { item: FeedItem }) {
  const car = item.vehicle?.kind === 'car' ? item.vehicle : null
  if (!car && !carInfoUrl(item.regnr)) return null
  return <div className="lot-actions">
    <CarInfoButton plate={item.regnr} />
    {car && <CardBlocketButton id={item.id} vehicle={car} />}
  </div>
}

function mileageText(mileage: VehicleDetails['mileage'], { t, number }: Locale) {
  return mileage ? t(mileage.uncertain ? 'mileageUncertain' : 'mileageMil', { value: number(mileage.value) }) : null
}

export function VehicleSpecs({ vehicle, locale }: { vehicle: VehicleDetails; locale: Locale }) {
  const { t } = locale
  const parts = [
    vehicle.year?.value, mileageText(vehicle.mileage, locale), vehicle.gearbox && t(vehicle.gearbox),
    vehicle.fuel.map(fuel => t(fuel)).join('/'),
  ].filter(Boolean)
  const alert = vehicle.drivingBan ? 'drivingBan' : vehicle.inspection?.status === 'uninspected' ? 'uninspected' : null
  if (!parts.length && !alert) return null
  return <div className="vehicle-specs">
    {parts.length > 0 && <div>{parts.join(' · ')}</div>}
    {alert && <span className="vehicle-alert">{t(alert)}</span>}
  </div>
}

export function VehicleFacts({ vehicle, locale, plate }: { vehicle: VehicleDetails; locale: Locale; plate: string | null }) {
  const { t, date } = locale
  const checked = vehicle.inspection
  const checkedDate = checked?.date ? date(Date.parse(checked.date)) : null
  const facts: [Message, string | number | null][] = [
    ['registrationPlate', plate],
    [vehicle.year?.source === 'registration' ? 'registrationYear' : 'modelYear', vehicle.year?.value ?? null],
    ['mileage', mileageText(vehicle.mileage, locale)],
    ['gearbox', vehicle.gearbox && t(vehicle.gearbox)],
    ['fuel', vehicle.fuel.length ? vehicle.fuel.map(fuel => t(fuel)).join(' / ') : null],
    ['inspection', checked ? [t(checked.status), checkedDate].filter(Boolean).join(' · ') : null],
    ['roadStatus', vehicle.drivingBan ? t('drivingBan') : null],
    ['keys', vehicle.keys],
  ]
  if (facts.every(([, value]) => value === null)) return null
  return <section aria-label={t('vehicle')}>
    <dl className="vehicle-facts">
      {facts.map(([label, value]) => value !== null && <div key={label}>
        <dt>{t(label)}</dt><dd>{label === 'registrationPlate' ? <code>{value}</code> : value}</dd>
      </div>)}
    </dl>
  </section>
}

export function RegistryButton({ plate, locale, onResult }: {
  plate: string; locale: Locale; onResult: (message: 'plateCopied' | 'plateCopyFailed') => void
}) {
  async function copy(event: MouseEvent<HTMLAnchorElement>) {
    // Let the link open normally under the same user gesture and handle clipboard access independently.
    if (event.defaultPrevented) return
    try {
      await navigator.clipboard.writeText(plate)
      onResult('plateCopied')
    } catch {
      onResult('plateCopyFailed')
    }
  }
  return <a className="car-info" href={TRANSPORTSTYRELSEN_URL} target="_blank" rel="noreferrer" onClick={copy}>
    {locale.t('transportstyrelsen')} ↗
  </a>
}
