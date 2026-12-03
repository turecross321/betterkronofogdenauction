import { useEffect, useRef } from 'react'
import * as L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { Point } from '../shared/types'

// Mainland Sweden, so a visitor sees at a glance where in the country the lot is.
const sweden: [number, number][] = [[55.3, 10.9], [69.1, 24.2]]

// A small, static-feeling map for one pickup place. Dragging is off on touch screens so the
// dialog keeps scrolling normally; the zoom buttons and the external link remain.
export default function DetailMap({ point, label }: { point: Point; label: string }) {
  const container = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const touch = matchMedia('(pointer: coarse)').matches
    const map = L.map(container.current!, {
      zoomSnap: 0.25, scrollWheelZoom: false, dragging: !touch, touchZoom: false,
      doubleClickZoom: !touch, boxZoom: false, keyboard: false,
    })
    map.fitBounds(L.latLngBounds(sweden).extend([point.lat, point.lng]), { padding: [8, 8] })
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(map)
    L.marker([point.lat, point.lng], {
      title: label, alt: label, keyboard: false,
      icon: L.divIcon({ className: 'pickup-marker single', html: '', iconSize: [22, 22] }),
    }).addTo(map)
    return () => { map.remove() }
  }, [point.lat, point.lng, label])
  return <div ref={container} className="detail-map" role="region" aria-label={label} />
}
