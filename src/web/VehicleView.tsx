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

export function CarInfoButton({ plate, compact }: { plate: FeedItem['regnr']; compact?: boolean }) {
  const url = carInfoUrl(plate)
  return url && <a className="car-info" href={url} target="_blank" rel="noreferrer">
    {compact ? 'car.info ↗' : <><strong>{plate}</strong> <span>car.info ↗</span></>}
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
  const main: [Message, string | number | null][] = [
    [vehicle.year?.source === 'registration' ? 'statRegistrationYear' : 'modelYear', vehicle.year?.value ?? null],
    ['statMileage', mileageText(vehicle.mileage, locale)],
    ['gearbox', vehicle.gearbox && t(vehicle.gearbox)],
    ['fuel', vehicle.fuel.length ? vehicle.fuel.map(fuel => t(fuel)).join(' / ') : null],
  ]
  const shown = main.filter(([, value]) => value !== null)
  const checked = vehicle.inspection
  const notes = [
    checked && [t(checked.status), checked.date ? date(Date.parse(checked.date)) : null].filter(Boolean).join(' '),
    vehicle.keys !== null && `${t('keys')}: ${vehicle.keys}`,
  ].filter(Boolean)
  if (!shown.length && !notes.length && !plate && !vehicle.drivingBan) return null
  return <section className="vehicle-overview" aria-label={t('vehicle')}>
    {shown.length > 0 && <dl className="vehicle-stats">
      {shown.map(([label, value]) => <div key={label}><dd>{value}</dd><dt>{t(label)}</dt></div>)}
    </dl>}
    {(plate || notes.length > 0 || vehicle.drivingBan) && <div className="vehicle-notes">
      {plate && <span className="plate" title={t('registrationPlate')}>{plate}</span>}
      {vehicle.drivingBan && <span className="vehicle-alert">{t('drivingBan')}</span>}
      {notes.length > 0 && <span>{notes.join(' · ')}</span>}
    </div>}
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
