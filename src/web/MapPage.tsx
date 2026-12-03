import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import * as L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { FeedItem } from '../shared/feed'
import { validPoint } from '../shared/query'
import type { Point } from '../shared/types'
import { distanceLabel, setHomePoint, useHomePoint } from './homePoint'
import type { Locale } from './i18n'
import { LotCard } from './ItemView'
import { collectPages } from './navigation'

interface Place { key: string; address: string | null; point: Point | null; lots: FeedItem[] }

const placeKey = (item: FeedItem) => (item.pickupAddress ?? item.address ?? '').trim().toLocaleLowerCase('sv-SE')

export default function MapPage({ local, account }: { local: Locale; account?: string }) {
  const { t } = local
  const home = useHomePoint()
  const [choosing, setChoosing] = useState(false)
  const [locating, setLocating] = useState(false)
  const [error, setError] = useState(false)
  const [selected, setSelected] = useState<string>()
  const [onlyVisible, setOnlyVisible] = useState(false)
  const [bounds, setBounds] = useState<L.LatLngBounds>()
  const container = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const map = useRef<L.Map>(null)
  const fitted = useRef(false)
  const query = useQuery({ queryKey: ['map-lots', account], queryFn: ({ signal }) => collectPages<FeedItem>('map', signal), refetchInterval: 60_000 })
  const places = useMemo(() => {
    const grouped = new Map<string, Place>()
    for (const lot of query.data ?? []) {
      const key = placeKey(lot)
      const place = grouped.get(key) ?? { key, address: lot.pickupAddress ?? lot.address, point: null, lots: [] }
      place.point ??= lot.pickupPoint
      place.lots.push(lot)
      grouped.set(key, place)
    }
    for (const place of grouped.values()) place.lots.sort((a, b) => (a.endsAt ?? Infinity) - (b.endsAt ?? Infinity))
    // Located places first (nearest first when a home point is set), then places we could not put on the map.
    return [...grouped.values()].sort((a, b) => Number(!a.point) - Number(!b.point)
      || (home && a.point && b.point ? L.latLng(home.lat, home.lng).distanceTo([a.point.lat, a.point.lng])
        - L.latLng(home.lat, home.lng).distanceTo([b.point.lat, b.point.lng]) : 0)
      || (a.address ?? '￿').localeCompare(b.address ?? '￿', 'sv-SE'))
  }, [query.data, home])

  useEffect(() => {
    const instance = L.map(container.current!, { scrollWheelZoom: false }).setView([62, 16], 4)
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(instance)
    const moved = () => setBounds(instance.getBounds())
    instance.on('moveend', moved)
    // Wheel zoom only after the map has been clicked, so the page scrolls normally past it.
    instance.on('focus click', () => instance.scrollWheelZoom.enable())
    instance.on('blur', () => instance.scrollWheelZoom.disable())
    map.current = instance
    fitted.current = false
    return () => { instance.remove(); map.current = null }
  }, [])

  useEffect(() => {
    const instance = map.current!
    const markers = L.layerGroup().addTo(instance)
    const all = L.latLngBounds([])
    for (const place of places) {
      if (!place.point) continue
      const position: L.LatLngTuple = [place.point.lat, place.point.lng]
      all.extend(position)
      const label = t('placeMarker', { address: place.address ?? '', count: place.lots.length })
      L.marker(position, {
        title: label, alt: label,
        icon: L.divIcon({ className: 'pickup-marker' + (place.key === selected ? ' selected' : ''), html: String(place.lots.length), iconSize: [32, 32] }),
      }).on('click', () => {
        setSelected(place.key)
        list.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
      }).addTo(markers)
    }
    if (!fitted.current && all.isValid()) {
      fitted.current = true
      instance.fitBounds(all, { padding: [24, 24], maxZoom: 10 })
    }
    return () => { markers.remove() }
  }, [places, selected, t])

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
  const chosen = places.find(place => place.key === selected)
  const shown = chosen ? [chosen]
    : onlyVisible && bounds ? places.filter(place => place.point && bounds.contains([place.point.lat, place.point.lng])) : places
  const lotCount = shown.reduce((sum, place) => sum + place.lots.length, 0)
  return <section className="map-page">
    <h1 className="planning-title">{t('map')}</h1>
    <p className="page-lead">{t('mapIntro')}</p>
    <div className="map-layout">
      <div className="map-column">
        <div ref={container} className={'auction-map' + (choosing ? ' choosing' : '')} role="region" aria-label={t('pickupMap')} />
        <div className="map-controls">
          <button className="button secondary" type="button" aria-pressed={choosing} onClick={() => setChoosing(!choosing)}>
            {t(choosing ? 'cancel' : 'chooseHome')}
          </button>
          <button className="text-button" type="button" disabled={locating} onClick={locate}>{t('useLocation')}</button>
          {home && <button className="text-button" type="button" onClick={() => setHomePoint(null)}>{t('clearHome')}</button>}
        </div>
        <p className="fine-print" role="status">{t(choosing ? 'clickHome' : home ? 'homeSet' : 'homePrivacy')}</p>
        {error && <p className="form-message error" role="alert">{t('locationError')}</p>}
      </div>
      <div ref={list} className="map-list" aria-labelledby="map-list-title">
        <div className="map-list-heading">
          <h2 id="map-list-title">{chosen ? chosen.address ?? t('pickupPlaceUnknown') : t('pickupPlaces')}</h2>
          {query.data && <p>{t(lotCount === 1 ? 'oneLot' : 'lotCount', { count: lotCount })}</p>}
          {chosen ? <button className="button secondary" type="button" onClick={() => setSelected(undefined)}>{t('allPlaces')}</button>
            : <label className="check"><input type="checkbox" checked={onlyVisible} onChange={event => setOnlyVisible(event.currentTarget.checked)} />
              {t('onlyVisiblePlaces')}</label>}
        </div>
        {query.isPending && <p role="status">{t('loading')}</p>}
        {query.isError && <p className="form-message error" role="alert">{t('feedError')} <button className="text-button" onClick={() => void query.refetch()}>{t('retry')}</button></p>}
        {query.data && !shown.length && <p>{t(places.length ? 'noPlacesInView' : 'noPlaces')}</p>}
        {shown.map(place => <section className="map-place" key={place.key} aria-label={place.address ?? t('pickupPlaceUnknown')}>
          {!chosen && <h3>{place.point ? <button type="button" className="place-button" onClick={() => {
            setSelected(place.key)
            map.current?.setView([place.point!.lat, place.point!.lng], Math.max(map.current.getZoom(), 11))
            list.current?.scrollIntoView({ block: 'start' })
          }}>{place.address ?? t('pickupPlaceUnknown')}</button> : place.address ?? t('pickupPlaceUnknown')}</h3>}
          <p className="map-place-meta">{[t(place.lots.length === 1 ? 'oneLot' : 'lotCount', { count: place.lots.length }),
            distanceLabel(home, place.point, local) ?? (place.point ? null : t('noMapPin'))].filter(Boolean).join(' · ')}</p>
          <div className="map-cards">{place.lots.map(item => <LotCard key={item.id} item={item} locale={local} account={account} isNew={false} />)}</div>
        </section>)}
      </div>
    </div>
  </section>
}
