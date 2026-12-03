import { useSyncExternalStore } from 'react'
import { haversineKm, validPoint } from '../shared/query'
import type { Point } from '../shared/types'
import type { Locale } from './i18n'
import { readLocal, writeLocal } from './navigation'

const storageKey = 'auction-home-point'
const stored = readLocal<unknown>(storageKey, null)
let point = validPoint(stored) ? stored : null
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useHomePoint() {
  return useSyncExternalStore(subscribe, () => point)
}

export function setHomePoint(value: Point | null) {
  point = value
  writeLocal(storageKey, point)
  listeners.forEach(listener => listener())
}

export function distanceLabel(home: Point | null, place: Point | null, local: Locale) {
  return home && place ? local.t('straightLine', { distance: local.number(haversineKm(home, place)) }) : null
}
