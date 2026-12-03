import { useEffect, useRef, useState, useSyncExternalStore, type MouseEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { FeedDetail, FeedItem } from '../shared/feed'
import { AUCTION_ORIGIN, carInfoUrl, expectedUrl, IMAGE_ORIGIN } from '../shared/links'
import type { Language, Locale, Message } from './i18n'
import { fetchJson, navigate, updatedUrl } from './navigation'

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

function Timing({ item, locale }: { item: FeedItem; locale: Locale }) {
  const { t, date } = locale
  if (item.status === 'ended') return item.endedAt === null
    ? <>{t('endDateUnknown')}</>
    : <time dateTime={new Date(item.endedAt).toISOString()}>{t('endedOn', { date: date(item.endedAt) })}</time>
  return item.endsAt === null ? <>{t('active')}</> : <Countdown at={item.endsAt} t={t} />
}

function Price({ item, locale }: { item: FeedItem; locale: Locale }) {
  const { t, money } = locale
  const hasBid = item.bid !== null && item.bid > 0
  if (item.status === 'ended') {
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

function OutcomeBadge({ outcome, locale }: { outcome: FeedItem['outcome']; locale: Locale }) {
  const message = { sold: 'sold', unsold: 'unsold', unknown: 'outcomeUnknown' } as const
  return <span className={`outcome-badge ${outcome}`}>{locale.t(message[outcome])}</span>
}

function CarInfoButton({ plate }: { plate: FeedItem['regnr'] }) {
  const url = carInfoUrl(plate)
  return url && <a className="car-info" href={url} target="_blank" rel="noreferrer">
    <strong>{plate}</strong> <span>car.info ↗</span>
  </a>
}

function Image({ src, fallback, eager, locale }: { src: string | null; fallback?: string | null; eager?: boolean; locale: Locale }) {
  const [failed, setFailed] = useState<string[]>([])
  const url = [src, fallback].find(candidate => candidate && !failed.includes(candidate))
  if (!url) return <div className="no-image"><span aria-hidden="true" />{locale.t('noImage')}</div>
  return <img src={url} alt="" decoding="async" loading={eager ? 'eager' : 'lazy'}
    onError={() => setFailed(previous => [...previous, url])} />
}

export function LotCard({ item, locale, isNew, hidden, onHide }: {
  item: FeedItem; locale: Locale; isNew: boolean; hidden: boolean; onHide: () => void
}) {
  const { t } = locale
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    navigate({ item: String(item.id) }, false, true)
  }
  return <article className="lot" data-outcome={item.status === 'ended' ? item.outcome : undefined}>
    <a className="lot-link" href={updatedUrl({ item: String(item.id) })} onClick={open}>
      <div className="lot-image">
        <Image src={item.thumbnailUrl} locale={locale} />
        {item.status === 'ended'
          ? <OutcomeBadge outcome={item.outcome} locale={locale} />
          : <div className="timing active"><Timing item={item} locale={locale} /></div>}
      </div>
      <div className="lot-text">
        <h2>{itemTitle(item, locale)}</h2>
        {item.address && <div className="address" title={item.address}>{item.address}</div>}
        {item.status === 'ended' && <div className="ended-date"><Timing item={item} locale={locale} /></div>}
        <div className="price-row">
          <Price item={item} locale={locale} />
          {isNew && <span className="new-badge" title={t('new')}>
            <span aria-hidden="true">{t('newShort')}</span><span className="sr-only">{t('new')}</span>
          </span>}
        </div>
      </div>
    </a>
    <CarInfoButton plate={item.regnr} />
    <button className="hide-lot icon-button" type="button" title={t(hidden ? 'restore' : 'hide')}
      aria-label={t(hidden ? 'restore' : 'hide')} onClick={onHide}>{hidden ? '↶' : '×'}</button>
    {item.warnings.length > 0 && <div className="card-warning" title={item.warnings.map(tag => t(tag)).join(', ')}>
      {t(item.warnings[0])}{item.warnings.length > 1 && <span aria-hidden="true"> +{item.warnings.length - 1}</span>}
    </div>}
  </article>
}

function marketplaceLinks(title: string, language: Language): [Message, string][] {
  const query = encodeURIComponent(title)
  return [
    ['tradera', `https://www.tradera.com/search?q=${query}`],
    ['blocket', `https://www.blocket.se/annonser/hela_sverige?q=${query}`],
    ['prisjakt', `https://www.prisjakt.nu/search?search=${query}`],
    ['auctionet', `https://auctionet.com/${language}/search?q=${query}`],
  ]
}

function Detail({ item, locale, language }: { item: FeedDetail; locale: Locale; language: Language }) {
  const { t } = locale
  const [selected, setSelected] = useState(0)
  const images = item.images.flatMap(src => expectedUrl(src, IMAGE_ORIGIN) ?? [])
  const auction = expectedUrl(item.url, AUCTION_ORIGIN)
  const photo = (number: number) => t('photo', { number: number + 1, total: images.length })
  const sections: [Message, string | null][] = [
    ['description', item.description], ['viewing', item.viewing?.text ?? null], ['pickup', item.pickup?.text ?? null],
    ['fees', item.fees], ['shipping', item.shippingNote ?? (item.shippingOffered ? t('shippingOnly') : null)],
  ]

  return <>
    <div className="detail-top">
      <div className="detail-gallery" data-outcome={item.status === 'ended' ? item.outcome : undefined}>
        <div className="detail-photo" role={images.length ? 'img' : undefined} aria-label={images.length ? photo(selected) : undefined}>
          <Image src={images[selected] ?? item.thumbnailUrl} fallback={item.thumbnailUrl} eager locale={locale} />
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
        </div>
        <h2 id="detail-title">{itemTitle(item, locale)}</h2>
        {item.address && <p className="address">{item.address}</p>}
        {item.warnings.length > 0 && <ul className="warning-list">{item.warnings.map(tag => <li key={tag}>{t(tag)}</li>)}</ul>}
        <Price item={item} locale={locale} />
        <div className="detail-actions">
          {auction && <a className="action" href={auction} target="_blank" rel="noreferrer">
            {t(item.status === 'active' ? 'bidButton' : 'officialPage')}
          </a>}
          <CarInfoButton plate={item.regnr} />
        </div>
      </div>
    </div>
    <div className="detail-sections">
      {sections.map(([key, value]) => value && <section key={key}><h3>{t(key)}</h3><p>{value}</p></section>)}
      {item.title && <section><h3>{t('relatedSearch')}</h3>
        <div className="marketplaces">{marketplaceLinks(item.title, language).map(([label, url]) =>
          <a key={label} href={url} target="_blank" rel="noreferrer">{t(label)}</a>)}</div>
      </section>}
    </div>
  </>
}

export function LotDialog({ id, locale, language }: { id: string; locale: Locale; language: Language }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const { t } = locale
  const query = useQuery({
    queryKey: ['item', id],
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
      {query.data ? <Detail item={query.data} locale={locale} language={language} />
        : query.isPending ? <p className="notice" role="status">{t('loadingDetail')}</p>
        : <div className="notice" role="alert">{t('detailError')} <button type="button" onClick={() => void query.refetch()}>{t('retry')}</button></div>}
    </div>
  </dialog>
}
