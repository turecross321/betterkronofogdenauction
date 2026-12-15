import { lazy, Suspense, useEffect, useId, useRef, useState, useSyncExternalStore, type MouseEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { FeedDetail, FeedItem } from '../shared/feed'
import { calendarEvent } from '../shared/calendar'
import { AUCTION_ORIGIN, expectedUrl, IMAGE_ORIGIN, isSwedishPlate, marketplaceLinks } from '../shared/links'
import { cleanVehicleName } from '../shared/vehicleName'
import type { Language, Locale, Message } from './i18n'
import { fetchJson, navigate, updatedUrl } from './navigation'
import { productType } from '../shared/productTypes'
import { CardValuation, ValuationBox } from './Valuation'
import { FavoriteMax, FavoriteStar } from './Favorites'
import { PriceChart } from './PriceChart'
import { distanceLabel, useHomePoint } from './homePoint'
import { haversineKm } from '../shared/query'
import { CarBlocketButton, CardVehicleActions, CarInfoButton, readVehicleName, RegistryButton, saveVehicleName,
  VehicleFacts, VehicleSpecs } from './VehicleView'

const DetailMap = lazy(() => import('./DetailMap'))

let now = Date.now()
let timer: ReturnType<typeof setInterval> | undefined
const clockListeners = new Set<() => void>()
function subscribeClock(listener: () => void) {
  clockListeners.add(listener)
  if (!timer) {
    now = Date.now()
    timer = setInterval(() => {
      now = Date.now()
      clockListeners.forEach(update => update())
    }, 1000)
  }
  return () => {
    clockListeners.delete(listener)
    if (!clockListeners.size) {
      clearInterval(timer)
      timer = undefined
    }
  }
}

function Countdown({ at, t }: { at: number; t: Locale['t'] }) {
  const time = useSyncExternalStore(subscribeClock, () => now)
  const seconds = Math.ceil((at - time) / 1000)
  if (seconds <= 0) return <>{t('awaitingClose')}</>
  const parts: [Message, number][] = [
    ['days', Math.floor(seconds / 86400)], ['hours', Math.floor(seconds / 3600) % 24],
    ['minutes', Math.floor(seconds / 60) % 60], ['seconds', seconds % 60],
  ]
  const first = parts.findIndex(([, count]) => count > 0)
  return <>{t('endsIn', { time: parts.slice(first, first + 2).map(([key, count]) => t(key, { count })).join(' ') })}</>
}

export function itemTitle(item: FeedItem, { t }: Locale) {
  return item.title ?? t('lot', { number: item.lotNumber ?? item.id })
}

export function Timing({ item, locale }: { item: FeedItem; locale: Locale }) {
  const { t, date } = locale
  if (item.status === 'ended') return item.endedAt === null
    ? <>{t('endDateUnknown')}</>
    : <time dateTime={new Date(item.endedAt).toISOString()}>{t('endedOn', { date: date(item.endedAt) })}</time>
  return item.endsAt === null ? <>{t('active')}</> : <Countdown at={item.endsAt} t={t} />
}

export function Price({ item, locale }: { item: FeedItem; locale: Locale }) {
  const { t, money } = locale
  const hasBid = item.bid !== null && item.bid > 0
  if (item.status === 'ended') {
    if (item.outcome === 'unsold') return <div className="price unsold-price"><strong>{t('unsold')}</strong></div>
    if (item.outcome === 'sold') return <div className="price hammer-price">
      {item.finalPrice === null ? <span>{t('priceUnknown')}</span> : <>
        <span>{t('finalPrice')}</span><strong>{money(item.finalPrice)}</strong>
      </>}
    </div>
    return item.outcome === 'unknown' && hasBid ? <div className="price">
      <span>{t('lastBid')}</span><strong>{money(item.bid!)}</strong>
    </div> : null
  }
  const label = t(hasBid || item.startPrice === null ? 'currentBid' : 'startPrice')
  const value = hasBid ? money(item.bid!) : item.startPrice === null ? t('noBid') : money(item.startPrice)
  return <div className="price"><span>{label}</span><strong>{value}</strong></div>
}

function OutcomeBadge({ outcome, locale, title }: { outcome: FeedItem['outcome']; locale: Locale; title?: string }) {
  const message = { sold: 'sold', unsold: 'unsold', unknown: 'outcomeUnknown' } as const
  return <span className={`outcome-badge ${outcome}`} title={title}>{locale.t(message[outcome])}</span>
}

export function Image({ src, fallback, eager, locale }: { src: string | null; fallback?: string | null; eager?: boolean; locale: Locale }) {
  const [failed, setFailed] = useState<string[]>([])
  const url = [src, fallback].find(candidate => candidate && !failed.includes(candidate))
  if (!url) return <div className="no-image"><span aria-hidden="true" />{locale.t('noImage')}</div>
  return <img src={url} alt="" decoding="async" loading={eager ? 'eager' : 'lazy'}
    onError={() => setFailed(previous => [...previous, url])} />
}

export function PhotoArrows({ count, index, onChange, locale }: {
  count: number; index: number; onChange: (index: number) => void; locale: Locale
}) {
  const { t } = locale
  if (count < 2) return null
  return <div className="photo-arrows">
    {([['previousPhoto', -1, 'M15 5l-7 7 7 7'], ['nextPhoto', 1, 'M9 5l7 7-7 7']] as const).map(([label, step, chevron]) =>
      <button key={label} type="button" className={label} aria-label={t(label)} title={t(label)}
        onClick={() => onChange((index + step + count) % count)}>{/* Drawn, not a text character, so it sits exactly in the middle. */}
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d={chevron} /></svg></button>)}
    <span className="photo-count">{index + 1}/{count}</span>
  </div>
}

// A second modal on top of the lot dialog. Escape, the close button or a click beside the picture return to the lot.
function FullscreenPhoto({ src, fallback, count, index, onChange, onClose, label, locale }: {
  src: string | null; fallback: string | null; count: number; index: number; label: string
  onChange: (index: number) => void; onClose: () => void; locale: Locale
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const touch = useRef<number | null>(null)
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])
  return <dialog ref={dialog} className="photo-viewer" aria-label={label}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); onClose() }}
    onClick={event => { if (!(event.target instanceof Element) || !event.target.closest('button, img')) onClose() }}
    onTouchStart={event => { touch.current = event.touches.length === 1 ? event.touches[0].clientX : null }}
    onTouchEnd={event => {
      const moved = touch.current === null ? 0 : event.changedTouches[0].clientX - touch.current
      if (Math.abs(moved) > 50 && count > 1) onChange((index + (moved < 0 ? 1 : -1) + count) % count)
    }}>
    <div className="viewer-photo"><Image key={index} src={src} fallback={fallback} eager locale={locale} /></div>
    <PhotoArrows count={count} index={index} onChange={onChange} locale={locale} />
    <button className="viewer-close" type="button" aria-label={locale.t('close')} title={locale.t('close')} onClick={onClose}>×</button>
  </dialog>
}

// Shortcuts from one lot to every active lot of its kind. Only language and theme carry over from the current view.
function MoreLikeThis({ item, locale }: { item: FeedDetail; locale: Locale }) {
  const { t } = locale
  const type = productType(item.title)
  const links: { text: string; params: Record<string, string> }[] = []
  if (type) links.push({ text: t(type.label), params: { q: type.query } })
  if (item.category) links.push({ text: t('allInCategory', { category: item.category.name }), params: { category: item.category.id } })
  if (!links.length) return null
  return <div className="more-like">{links.map(({ text, params }) => {
    const target = new URLSearchParams(params)
    const current = new URLSearchParams(window.location.search)
    for (const key of ['lang', 'theme']) { const value = current.get(key); if (value) target.set(key, value) }
    const href = '/?' + target
    return <a key={text} href={href} onClick={event => {
      if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      history.pushState(null, '', href)
      window.dispatchEvent(new PopStateEvent('popstate'))
      window.scrollTo(0, 0)
    }}>{text} <span aria-hidden="true">→</span></a>
  })}</div>
}

export function LotCard({ item, locale, isNew, account }: {
  item: FeedItem; locale: Locale; isNew: boolean; account?: string
}) {
  const { t } = locale
  const distance = distanceLabel(useHomePoint(), item.pickupPoint, locale)
  const [photo, setPhoto] = useState(0)
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    navigate({ item: String(item.id) }, false, true)
  }
  return <article className="lot" data-outcome={item.status === 'ended' ? item.outcome : undefined}>
    <a className="lot-link" href={updatedUrl({ item: String(item.id) })} onClick={open}>
      <div className="lot-image">
        <Image key={photo} src={photo ? item.images[photo] : item.thumbnailUrl} fallback={item.thumbnailUrl} locale={locale} />
        {item.status === 'ended'
          ? <OutcomeBadge outcome={item.outcome} locale={locale} title={item.outcome === 'unknown' ? t('outcomeUnknownHelp') : undefined} />
          : <div className="timing active"><Timing item={item} locale={locale} /></div>}
      </div>
      <div className="lot-text">
        <h2>{itemTitle(item, locale)}</h2>
        {(item.pickupAddress ?? item.address) && <div className="address" title={item.pickupAddress ?? item.address ?? ''}>{item.pickupAddress ?? item.address}</div>}
        {distance && <div className="distance">{distance}</div>}
        {item.status === 'ended' && <div className="ended-date"><Timing item={item} locale={locale} /></div>}
        {item.vehicle && <VehicleSpecs vehicle={item.vehicle} locale={locale} />}
        <div className="price-row">
          <Price item={item} locale={locale} />
          {isNew && <span className="new-badge" title={t('new')}>
            <span aria-hidden="true">{t('newShort')}</span><span className="sr-only">{t('new')}</span>
          </span>}
        </div>
        <CardValuation item={item} locale={locale} />
      </div>
    </a>
    <PhotoArrows count={item.images.length} index={photo} onChange={setPhoto} locale={locale} />
    {account && <FavoriteStar id={item.id} account={account} local={locale} />}
    <CardVehicleActions item={item} />
    {item.warnings.length > 0 && <div className="card-warning" title={item.warnings.map(tag => t(tag)).join(', ')}>
      {t(item.warnings[0])}{item.warnings.length > 1 && <span aria-hidden="true"> +{item.warnings.length - 1}</span>}
    </div>}
  </article>
}

function CalendarDownloads({ item, local }: { item: FeedDetail; local: Locale }) {
  const { t } = local
  const events = [
    { kind: 'end', label: 'auctionEnd', startsAt: item.status === 'active' ? item.endsAt : null },
    { kind: 'viewing', label: 'viewing', ...item.viewing },
    { kind: 'pickup', label: 'pickup', ...item.pickup },
  ] as const
  const valid = events.filter(event => event.startsAt != null)
  if (!valid.length) return null
  return <section><h3>{t('calendar')}</h3>
    <div className="calendar-links">{valid.map(event => <button key={event.kind} className="text-button" type="button"
      onClick={() => {
        const content = calendarEvent({ ...event, startsAt: event.startsAt!, itemId: item.id,
          title: t(event.label) + ' · ' + itemTitle(item, local), url: item.url })
        const url = URL.createObjectURL(new Blob([content], { type: 'text/calendar;charset=utf-8' }))
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = 'auction-' + item.id + '-' + event.kind + '.ics'
        anchor.click()
        setTimeout(() => URL.revokeObjectURL(url), 1_000)
      }}>{t(event.label)} (.ics)</button>)}</div>
  </section>
}

function PickupPlace({ item, locale }: { item: FeedDetail; locale: Locale }) {
  const { t, number } = locale
  const home = useHomePoint()
  const address = item.pickupAddress ?? item.pickup?.address ?? item.address
  if (!item.pickup?.text && !address) return null
  const point = item.pickupPoint
  const external = point
    ? `https://www.openstreetmap.org/?mlat=${point.lat}&mlon=${point.lng}#map=15/${point.lat}/${point.lng}`
    : address && `https://www.openstreetmap.org/search?query=${encodeURIComponent(address)}`
  const pending = item.pickupGeocode === 'pending'
  return <section className="pickup-place">
    <h3>{t('pickup')}</h3>
    {item.pickup?.text && <p>{item.pickup.text}</p>}
    {address && <p className="pickup-address"><strong>{address}</strong>
      {home && point && <span>{t('distanceFromHome', { distance: number(haversineKm(home, point)) })}</span>}</p>}
    {point ? <Suspense fallback={<div className="detail-map" />}><DetailMap point={point} label={t('pickupMapLabel', { address: address ?? '' })} /></Suspense>
      : address && <p className="fine-print">{t(pending ? 'placeNotLocatedYet' : 'placeNotLocated')}</p>}
    {external && <a className="external-link" href={external} target="_blank" rel="noreferrer">{t(point ? 'openInMap' : 'searchInMap')} ↗</a>}
  </section>
}

function Detail({ item, locale, language, account }: { item: FeedDetail; locale: Locale; language: Language; account?: string }) {
  const { t } = locale
  const distance = distanceLabel(useHomePoint(), item.pickupPoint, locale)
  const [selected, setSelected] = useState(0)
  const [fullscreen, setFullscreen] = useState(false)
  const [nameDraft, setNameDraft] = useState<string | null>(() => item.vehicle ? readVehicleName(item.id) : null)
  const searchNameHintId = useId()
  const [registryFeedback, setRegistryFeedback] = useState<'plateCopied' | 'plateCopyFailed' | null>(null)
  const car = item.vehicle?.kind === 'car'
  const year = item.vehicle?.year?.value ?? null
  const searchName = item.vehicle
    ? nameDraft === null ? item.vehicle.searchName : cleanVehicleName(nameDraft, item.regnr)
    : item.title
  const links = searchName ? marketplaceLinks(searchName, language, car, year) : []
  const plate = isSwedishPlate(item.regnr) ? item.regnr : null
  function editName(value: string | null) {
    setNameDraft(value)
    saveVehicleName(item.id, value ? cleanVehicleName(value, item.regnr) || null : null)
  }
  const images = item.images.flatMap(src =>
    /^\/api\/items\/\d+\/images\/\d+$/.test(src) ? [src] : expectedUrl(src, IMAGE_ORIGIN) ?? [])
  const auction = expectedUrl(item.url, AUCTION_ORIGIN)
  const photo = (number: number) => t('photo', { number: number + 1, total: images.length })
  const sections: [Message, string | null][] = [
    ['description', item.description], ['viewing', item.viewing?.text ?? null],
    ['fees', item.status === 'active' && item.estimate?.basis.length ? null : item.fees], ['shipping', item.shippingNote ?? (item.shippingOffered ? t('shippingOnly') : null)],
  ]
  const searchSection = (item.vehicle || links.length > 0) && <section><h3>{t('relatedSearch')}</h3>
    {item.vehicle && <div className="vehicle-name-editor">
      <label className="field">{t('carSearchName')}
        <input type="text" value={nameDraft ?? item.vehicle.searchName} maxLength={160} aria-describedby={searchNameHintId}
          onChange={event => editName(event.currentTarget.value)} />
      </label>
      {nameDraft !== null && <button className="text-button" type="button" onClick={() => editName(null)}>{t('resetCarSearchName')}</button>}
    </div>}
    {item.vehicle && <p className="vehicle-name-hint" id={searchNameHintId}>{t('carSearchNameHelp')}</p>}
    <div className="marketplaces">{links.filter(([label]) => label !== 'blocket' || !car).map(([label, url]) =>
      <a key={label} href={url} target="_blank" rel="noreferrer">{t(label)}</a>)}</div>
  </section>

  return <>
    <div className="detail-top">
      <div className="detail-gallery" data-outcome={item.status === 'ended' ? item.outcome : undefined}>
        <div className="photo-frame" onKeyDown={event => {
          const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
          if (step && images.length > 1) setSelected((selected + step + images.length) % images.length)
        }}>
          <button className="detail-photo" type="button" disabled={!images.length && !item.thumbnailUrl}
            aria-label={[images.length ? photo(selected) : null, t('fullscreen')].filter(Boolean).join(' – ')} title={t('fullscreen')}
            onClick={() => setFullscreen(true)}>
            <Image src={images[selected] ?? item.thumbnailUrl} fallback={item.thumbnailUrl} eager locale={locale} />
          </button>
          <PhotoArrows count={images.length} index={selected} onChange={setSelected} locale={locale} />
          {fullscreen && <FullscreenPhoto src={images[selected] ?? item.thumbnailUrl} fallback={item.thumbnailUrl}
            count={images.length} index={selected} onChange={setSelected} onClose={() => setFullscreen(false)}
            label={itemTitle(item, locale)} locale={locale} />}
        </div>
        {images.length > 1 && <div className="photo-strip">
          {images.map((src, index) => <button key={src} type="button" aria-label={photo(index)} aria-pressed={index === selected}
            onClick={() => setSelected(index)}><Image src={src} locale={locale} /></button>)}
        </div>}
      </div>
      <div className="detail-heading">
        <div className="detail-status">
          {item.status === 'ended' && <OutcomeBadge outcome={item.outcome} locale={locale} />}
          <span className={`timing ${item.status}`}><Timing item={item} locale={locale} /></span>
          {account && <FavoriteStar id={item.id} account={account} local={locale} />}
        </div>
        <h2 id="detail-title">{itemTitle(item, locale)}</h2>
        <MoreLikeThis item={item} locale={locale} />
        {item.status === 'ended' && item.outcome === 'unknown' && <p className="outcome-note">{t('outcomeUnknownHelp')}</p>}
        {(item.pickupAddress ?? item.address) && <p className="address">{item.pickupAddress ?? item.address}</p>}
        {distance && <p className="distance">{distance}</p>}
        {item.warnings.length > 0 && <ul className="warning-list">{item.warnings.map(tag => <li key={tag}>{t(tag)}</li>)}</ul>}
        <Price item={item} locale={locale} />
        <ValuationBox item={item} locale={locale} />
        {account && item.status === 'active' && <FavoriteMax id={item.id} account={account} local={locale} />}
        <div className="detail-actions">
          {auction && <a className="action" href={auction} target="_blank" rel="noreferrer">
            {t(item.status === 'active' ? 'bidButton' : 'officialPage')}
          </a>}
          {!item.vehicle && <CarInfoButton plate={item.regnr} />}
        </div>
      </div>
    </div>
    <div className="detail-sections">
      {item.bidHistory.length > 0 && <PriceChart bids={item.bidHistory}
        endedAt={item.status === 'ended' ? item.endedAt : null} active={item.status === 'active'} locale={locale} />}
      {item.vehicle && <section className="vehicle-summary">
        <h3>{t('vehicle')}</h3>
        <VehicleFacts vehicle={item.vehicle} locale={locale} plate={plate} />
        <div className="vehicle-links">
          {plate && <CarInfoButton plate={plate} compact />}
          {car && searchName && <CarBlocketButton name={searchName} year={year} />}
          {plate && <RegistryButton plate={plate} locale={locale} onResult={setRegistryFeedback} />}
        </div>
        <p className="registry-feedback" role="status">{registryFeedback && <>
          {t(registryFeedback)} {registryFeedback === 'plateCopyFailed' && <code>{plate}</code>}
        </>}</p>
      </section>}
      <PickupPlace item={item} locale={locale} />
      <CalendarDownloads item={item} local={locale} />
      {item.vehicle && searchSection}
      {sections.map(([key, value]) => value && <section key={key}><h3>{t(key)}</h3><p>{value}</p></section>)}
      {!item.vehicle && searchSection}
      <section><h3>{t('similarSales')}</h3>
        {item.similarSales.length ? <ul className="similar-sales">{item.similarSales.map(sale => <li key={sale.id}>
          <a href={updatedUrl({ item: String(sale.id) })} onClick={event => {
            if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
            event.preventDefault()
            navigate({ item: String(sale.id) }, true)
          }}>{sale.title ?? t('lot', { number: sale.id })}</a>
          <span>{locale.money(sale.price)} · {sale.date === null ? t('endDateUnknown') : locale.date(sale.date)}</span>
        </li>)}</ul> : <p>{t('noSimilarSales')}</p>}
      </section>
    </div>
  </>
}

export function LotDialog({ id, locale, language, account }: { id: string; locale: Locale; language: Language; account?: string }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const { t } = locale
  const query = useQuery({
    queryKey: ['item', id, account],
    queryFn: ({ signal }) => fetchJson<FeedDetail>(`/api/items/${encodeURIComponent(id)}`, signal),
    refetchInterval: query => query.state.data?.outcome === 'unknown' ? 60_000 : false,
  })
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])
  const close = () => {
    if (history.state?.fromFeed) history.back()
    else navigate({ item: null }, true)
  }
  return <dialog ref={dialog} className="detail-dialog" aria-label={query.data ? itemTitle(query.data, locale) : t('detail')}
    onCancel={event => { event.preventDefault(); close() }} onClick={event => { if (event.target === event.currentTarget) close() }}>
    <div className="detail-inner">
      <button className="dialog-close icon-button" type="button" aria-label={t('close')} title={t('close')} onClick={close}>×</button>
      {query.data ? <Detail key={account + ':' + id} item={query.data} locale={locale} language={language} account={account} />
        : query.isPending ? <p className="notice" role="status">{t('loadingDetail')}</p>
        : <div className="notice" role="alert">{t('detailError')} <button type="button" onClick={() => void query.refetch()}>{t('retry')}</button></div>}
    </div>
  </dialog>
}
