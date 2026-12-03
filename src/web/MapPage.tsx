import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import * as L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { MapLot } from '../shared/planning'
import { validPoint } from '../shared/query'
import { distanceLabel, setHomePoint, useHomePoint } from './homePoint'
import type { Locale } from './i18n'
import { collectPages, navigate, updatedUrl } from './navigation'

export default function MapPage({ local }: { local: Locale }) {
  const { t } = local
  const home = useHomePoint()
  const [choosing, setChoosing] = useState(false)
  const [locating, setLocating] = useState(false)
  const [error, setError] = useState(false)
  const [selected, setSelected] = useState<string>()
  const container = useRef<HTMLDivElement>(null)
  const map = useRef<L.Map>(null)
  const fitted = useRef(false)
  const query = useQuery({ queryKey: ['map-lots'], queryFn: ({ signal }) => collectPages<MapLot>('map', signal), refetchInterval: 60_000 })
  const groups = useMemo(() => {
    const grouped = new Map<string, MapLot[]>()
    for (const lot of query.data ?? []) {
      const group = grouped.get(lot.address) ?? []
      group.push(lot)
      grouped.set(lot.address, group)
    }
    return [...grouped].sort(([a], [b]) => a.localeCompare(b, 'sv-SE'))
  }, [query.data])

  useEffect(() => {
    const instance = L.map(container.current!).setView([62, 16], 4)
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(instance)
    map.current = instance
    fitted.current = false
    return () => { instance.remove(); map.current = null }
  }, [])

  useEffect(() => {
    const instance = map.current!
    const markers = L.layerGroup().addTo(instance)
    const bounds = L.latLngBounds([])
    for (const [address, lots] of groups) {
      const point = lots[0].point
      if (!point) continue
      const position: L.LatLngTuple = [point.lat, point.lng]
      bounds.extend(position)
      L.marker(position, {
        title: address, alt: address,
        icon: L.divIcon({ className: 'pickup-marker', html: String(lots.length), iconSize: [32, 32] }),
      }).on('click', () => {
        setSelected(address)
        document.getElementById('map-places')?.scrollIntoView({ block: 'nearest' })
      }).addTo(markers)
    }
    if (!fitted.current && bounds.isValid()) {
      fitted.current = true
      instance.fitBounds(bounds, { padding: [24, 24], maxZoom: 10 })
    }
    return () => { markers.remove() }
  }, [groups])

  useEffect(() => {
    const instance = map.current!
    if (!choosing) return
    const choose = (event: L.LeafletMouseEvent) => {
      const point = { lat: event.latlng.lat, lng: event.latlng.wrap().lng }
      if (!validPoint(point)) return
      setHomePoint(point)
      setChoosing(false)
    }
    instance.on('click', choose)
    return () => { instance.off('click', choose) }
  }, [choosing])

  useEffect(() => {
    if (!home) return
    const marker = L.circleMarker([home.lat, home.lng], {
      className: 'home-marker', radius: 8, interactive: false,
    }).addTo(map.current!)
    return () => { marker.remove() }
  }, [home])

  const locate = () => {
    setError(false)
    if (!navigator.geolocation) { setError(true); return }
    setLocating(true)
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      setHomePoint({ lat: coords.latitude, lng: coords.longitude })
      setChoosing(false)
      setLocating(false)
    }, () => { setError(true); setLocating(false) }, { timeout: 10_000 })
  }
  const visible = selected ? groups.filter(([address]) => address === selected) : groups
  return <section className="map-page">
    <h1 className="planning-title">{t('map')}</h1>
    <div className="map-controls">
      <button className="action" type="button" aria-pressed={choosing} onClick={() => setChoosing(!choosing)}>
        {t(choosing ? 'cancel' : 'chooseHome')}
      </button>
      <button className="text-button" type="button" disabled={locating} onClick={locate}>{t('useLocation')}</button>
      {home && <button className="text-button" type="button" onClick={() => setHomePoint(null)}>{t('clearHome')}</button>}
    </div>
    <p role="status">{t(choosing ? 'clickHome' : home ? 'homeSet' : 'homePrivacy')}</p>
    {error && <p role="alert">{t('locationError')}</p>}
    <div ref={container} className={'auction-map' + (choosing ? ' choosing' : '')} aria-label={t('pickupMap')} />
    <section id="map-places">
      <h2>{t('pickupPlaces')}</h2>
      {query.isPending && <p role="status">{t('loading')}</p>}
      {query.isError && <p role="alert">{t('feedError')} <button className="text-button" onClick={() => void query.refetch()}>{t('retry')}</button></p>}
      {query.data && !groups.length && <p>{t('noPlaces')}</p>}
      {selected && <button className="text-button" onClick={() => setSelected(undefined)}>{t('allPlaces')}</button>}
      {visible.map(([address, lots]) => <details className="map-place" key={address} open={selected === address || undefined}>
        <summary>{[address, local.number(lots.length), distanceLabel(home, lots[0].point, local)
          ?? (lots[0].point ? null : t('noMapPin'))].filter(Boolean).join(' · ')}</summary>
        <ul>{lots.map(lot => <li key={lot.id}>
          <a href={updatedUrl({ item: String(lot.id) })} onClick={event => {
            if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
            event.preventDefault()
            navigate({ item: String(lot.id) }, false, true)
          }}>{lot.title}</a>
        </li>)}</ul>
      </details>)}
    </section>
  </section>
}
