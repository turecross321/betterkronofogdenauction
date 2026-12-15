import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useInfiniteQuery, useQuery, type InfiniteData } from '@tanstack/react-query'
import { useWindowVirtualizer } from '@tanstack/react-virtual'
import { defaultSort, sorts, statuses, warningTags, type FeedFacets, type FeedItem, type FeedPage,
  type FeedStatus, type SearchSummary, type SyncStatus } from '../shared/feed'
import { haversineKm } from '../shared/query'
import { BrowseNav } from './BrowseNav'
import { setHomePoint, useHomePoint } from './homePoint'
import type { Language, Locale } from './i18n'
import { LotCard, LotDialog } from './ItemView'
import { fetchJson, navigate, readLocal, updatedUrl, useParams, writeLocal } from './navigation'

const visitKey = 'auction-feed-last-visit'

function SearchBox({ value, t }: { value: string; t: Locale['t'] }) {
  // Read the address itself: after Back or Forward this can mount before the new value has arrived,
  // and a stale draft would then overwrite the page being returned to.
  const [draft, setDraft] = useState(() => new URLSearchParams(window.location.search).get('q') ?? '')
  useEffect(() => {
    if (draft.trim() === value) return
    const timer = setTimeout(() => navigate({ q: draft.trim() || null }, true), 270)
    return () => clearTimeout(timer)
  }, [draft, value])
  return <form className="search" role="search" onSubmit={event => {
    event.preventDefault()
    navigate({ q: draft.trim() || null }, true)
  }}>
    <span className="search-icon" aria-hidden="true" />
    <input type="search" aria-label={t('search')} placeholder={t('searchPlaceholder')}
      value={draft} maxLength={200} onChange={event => setDraft(event.currentTarget.value)}
      onBlur={() => { if (draft.trim() !== value) navigate({ q: draft.trim() || null }, true) }} />
    {!!draft && <button className="icon-button" type="button" aria-label={t('clearSearch')} title={t('clearSearch')}
      onClick={() => { setDraft(''); navigate({ q: null }, true) }}>×</button>}
  </form>
}

function SearchField({ value, t }: { value: string; t: Locale['t'] }) {
  // Keep the focused input mounted when its own debounced URL update arrives.
  const [epoch, setEpoch] = useState(0)
  useEffect(() => {
    const reset = () => setEpoch(key => key + 1)
    window.addEventListener('popstate', reset)
    return () => window.removeEventListener('popstate', reset)
  }, [])
  return <SearchBox key={epoch} value={value} t={t} />
}

export function FacetSelect({ value, options, fallback, update, label }: {
  value: string; options: FeedFacets['categories']; fallback: string; update: (value: string) => void; label: string
}) {
  return <label className="field"><span>{label}</span>
    <select value={value} onChange={event => update(event.currentTarget.value)}>
      <option value="">{fallback}</option>
      {value && !options.some(option => option.id === value) && <option value={value}>{value}</option>}
      {options.map(option => <option key={option.id} value={option.id}>{option.name} ({option.count})</option>)}
    </select>
  </label>
}

const filterKeys = ['category', 'county', 'maxPrice', 'shipping', 'warning', 'exclude'] as const
const browserFilters = [...filterKeys, 'maxKm'] as const

function FilterPanel({ status, params, t }: { status: FeedStatus; params: URLSearchParams; t: Locale['t'] }) {
  const { data } = useQuery({
    queryKey: ['facets', status], staleTime: 120_000,
    queryFn: ({ signal }) => fetchJson<FeedFacets>(`/api/facets?status=${status}`, signal),
  })
  const warnings = params.getAll('warning')
  const maxPrice = params.get('maxPrice') ?? ''
  const maxKm = params.get('maxKm') ?? ''
  const home = useHomePoint()
  const [location, setLocation] = useState<'idle' | 'locating' | 'denied' | 'error'>('idle')

  function locate() {
    if (!navigator.geolocation) { setLocation('error'); return }
    setLocation('locating')
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      setHomePoint({ lat: coords.latitude, lng: coords.longitude })
      setLocation('idle')
    }, error => setLocation(error.code === error.PERMISSION_DENIED ? 'denied' : 'error'), { timeout: 10_000 })
  }

  return <div id="filters" className="filter-panel">
    <div className="filter-fields">
      <FacetSelect label={t('category')} options={data?.categories ?? []} value={params.get('category') ?? ''}
        fallback={t('anyCategory')} update={value => navigate({ category: value || null })} />
      <FacetSelect label={t('county')} options={data?.counties ?? []} value={params.get('county') ?? ''}
        fallback={t('anyCounty')} update={value => navigate({ county: value || null })} />
      <label className="field"><span>{t(status === 'ended' ? 'maxSoldPrice' : 'maxPrice')}</span>
        <input key={maxPrice} type="text" inputMode="numeric" pattern="[0-9]*" maxLength={12} defaultValue={maxPrice}
          onBlur={event => {
            const value = event.currentTarget.value.trim()
            if (/^\d*$/.test(value)) navigate({ maxPrice: value || null })
            else event.currentTarget.value = maxPrice
          }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} />
      </label>
      <div className="field distance-filter">
        <label className="field"><span>{t('maxDistance')}</span>
          <input key={maxKm} defaultValue={maxKm} type="number" min="0" max="20040" step="any" disabled={!home}
            aria-describedby={home ? undefined : 'distance-filter-help'}
            onBlur={event => {
              if (event.currentTarget.validity.valid) navigate({ maxKm: event.currentTarget.value || null })
              else event.currentTarget.value = maxKm
            }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} />
        </label>
        {!home && <div className="distance-filter-help">
          <small id="distance-filter-help">{t('distanceFilterHelp')}</small>
          <button className="text-button" type="button" disabled={location === 'locating'} onClick={locate}>{t('useLocation')}</button>
          <a className="text-button" href={updatedUrl({ view: 'map' })}>{t('setHomeOnMap')}</a>
          {(location === 'denied' || location === 'error') && <small role="alert">{t(location === 'denied' ? 'locationDenied' : 'locationError')}</small>}
        </div>}
      </div>
      <label className="check shipping"><input type="checkbox" checked={params.get('shipping') === '1'}
        onChange={event => navigate({ shipping: event.currentTarget.checked ? '1' : null })} />{t('shippingOnly')}</label>
      <label className="field"><span>{t('excludedWords')}</span>
        <input key={params.get('exclude') ?? ''} maxLength={200} defaultValue={params.get('exclude') ?? ''}
          onBlur={event => navigate({ exclude: event.currentTarget.value.trim() || null })}
          onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} />
      </label>
    </div>
    <div className="filter-bottom">
      <fieldset><legend>{t('warningsOnlyWith')}</legend>
        <div className="checks">{warningTags.map(tag => <label key={tag} className="check">
          <input type="checkbox" checked={warnings.includes(tag)} onChange={event => navigate({ warning: event.currentTarget.checked
            ? [...warnings, tag] : warnings.filter(warning => warning !== tag) })} />{t(tag)}
        </label>)}</div>
      </fieldset>
      <button className="text-button" type="button" onClick={() => navigate(Object.fromEntries(browserFilters.map(key => [key, null])))}>{t('reset')}</button>
    </div>
  </div>
}

function Summary({ summary, locale, showOutcomes }: { summary: SearchSummary; locale: Locale; showOutcomes: boolean }) {
  const { t, money } = locale
  return <div className="summary" aria-live="polite">
    <strong>{summary.count === 1 ? t('oneMatch') : t('matches', { count: summary.count })}</strong>
    {showOutcomes && <span>{t('outcomeCounts', { sold: summary.soldCount, unsold: summary.unsoldCount })}
      {summary.unknownEndedCount > 0 && <> · {t('unknownCount', { count: summary.unknownEndedCount })}</>}
    </span>}
    {summary.median !== null && summary.min !== null && summary.max !== null ? <>
      <span>{t('median')} <b>{money(summary.median)}</b></span>
      <span>{t('range')} <b>{money(summary.min)} – {money(summary.max)}</b></span>
    </> : showOutcomes && summary.soldCount > 0 && <span>{t('noPricedMatches')}</span>}
  </div>
}

function SyncIndicator({ locale }: { locale: Locale }) {
  const { t, recentTimestamp } = locale
  const status = useQuery({
    queryKey: ['sync'], queryFn: ({ signal }) => fetchJson<SyncStatus>('/api/status', signal),
    refetchInterval: query => {
      const data = query.state.data
      const backlog = (data?.queuedDetails ?? 0) + (data?.queuedOutcomes ?? 0) + (data?.pendingImages ?? 0)
      return backlog > 0 ? 15_000 : 60_000
    },
  })
  const last = Math.max(0, ...(status.data?.sync.map(source => source.last_success_at ?? 0) ?? []))
  const failures = status.data?.sync.reduce((sum, source) => sum + source.consecutive_failures, 0) ?? 0
  const backlog = (status.data?.queuedDetails ?? 0) + (status.data?.queuedOutcomes ?? 0) + (status.data?.pendingImages ?? 0)
  if (status.isPending) return null
  return <p className={failures || status.isError || !last || backlog > 0 ? 'sync' : 'sync healthy'} role="status">
    <span className={`sync-dot ${failures || status.isError ? 'issue' : backlog > 0 ? 'busy' : last ? 'ok' : ''}`} aria-hidden="true" />
    {last ? t('synced', { date: recentTimestamp(last) }) : !failures && !status.isError ? t('syncPending') : null}
    {!status.isError && backlog > 0 && <>{last > 0 && ' · '}{t('syncBacklog', { count: backlog })}</>}
    {(status.isError || failures > 0) && <>{(last > 0 || backlog > 0) && ' · '}{t(status.isError ? 'syncUnavailable' : 'syncFailure')}</>}
  </p>
}

function useVisit() {
  const [last] = useState(() => readLocal<number>(visitKey, 0))
  useEffect(() => { writeLocal(visitKey, Date.now()) }, [])
  return last
}

function VirtualGrid({ items, locale, lastVisit, above, loadMore, canLoadMore, account }: {
  items: FeedItem[]; locale: Locale; lastVisit: number;
  above: React.RefObject<HTMLElement | null>; loadMore: () => void; canLoadMore: boolean; account?: string
}) {
  const list = useRef<HTMLDivElement>(null)
  const [layout, setLayout] = useState({ columns: 1, top: 0 })
  useLayoutEffect(() => {
    const element = list.current!
    const update = () => {
      const width = element.clientWidth
      const columns = width >= 1050 ? 4 : width >= 740 ? 3 : width >= 318 ? 2 : 1
      const top = element.getBoundingClientRect().top + window.scrollY
      setLayout(previous => previous.columns === columns && previous.top === top ? previous : { columns, top })
    }
    const observer = new ResizeObserver(update)
    observer.observe(element)
    if (above.current) observer.observe(above.current)
    window.addEventListener('resize', update)
    update()
    return () => { observer.disconnect(); window.removeEventListener('resize', update) }
  }, [above])
  const { columns, top } = layout
  const rows = Math.ceil(items.length / columns)
  const grid = useWindowVirtualizer({ count: rows, estimateSize: () => 360, gap: 16, overscan: 3, scrollMargin: top })
  const virtualRows = grid.getVirtualItems()
  const tail = virtualRows.at(-1)?.index ?? -1
  useEffect(() => {
    if (canLoadMore && tail >= rows - 2) loadMore()
  }, [tail, rows, canLoadMore, loadMore])
  return <div ref={list} className="lots" style={{ height: grid.getTotalSize() }}>
    {virtualRows.map(row => <div key={row.key} className="lot-row" data-index={row.index} ref={grid.measureElement}
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, transform: `translateY(${row.start - top}px)` }}>
      {items.slice(row.index * columns, (row.index + 1) * columns).map(item => <LotCard key={item.id} item={item} locale={locale} account={account}
        isNew={item.status === 'active' && lastVisit > 0 && item.firstSeen > lastVisit} />)}
    </div>)}
  </div>
}

export function Feed({ language, local, header, account }: { language: Language; local: Locale; header: React.ReactNode; account?: string }) {
  const params = useParams()
  const { t } = local

  const requestedStatus = params.get('status')
  const status = statuses.find(value => value === requestedStatus) ?? 'active'
  const sort = sorts.find(value => value === params.get('sort')) ?? defaultSort(status)
  const home = useHomePoint()
  const nearest = Boolean(home && params.get('sort') === 'distance')
  const distanceInput = params.get('maxKm')
  const limitKm = home && distanceInput && /^\d+(?:\.\d+)?$/.test(distanceInput) && Number(distanceInput) <= 20040
    ? Number(distanceInput) : null
  const search = params.get('q') ?? ''
  const numberOfFilters = browserFilters.reduce((count, key) => count + params.getAll(key).filter(Boolean).length, 0)
  const filtered = Boolean(search.trim() || numberOfFilters)
  const showFilters = params.get('filters') === '1'
  const detail = params.get('item')
  const deals = params.get('deals') === '1'
  const byDistance = !deals && (nearest || limitKm !== null)
  const includeLow = params.get('low') === '1'
  const lastVisit = useVisit()
  const above = useRef<HTMLDivElement>(null)

  const request = new URLSearchParams({ status, sort })
  if (search) request.set('q', search)
  for (const key of filterKeys) for (const value of params.getAll(key)) if (value) request.append(key, value)
  const endpoint = deals ? 'deals' : 'items'
  const signature = deals ? `low=${Number(includeLow)}` : request.toString()
  const query = useInfiniteQuery<FeedPage, Error, InfiniteData<FeedPage, string | null>, readonly unknown[], string | null>({
    queryKey: ['lots', endpoint, signature, account, byDistance], initialPageParam: null as string | null, staleTime: 30_000,
    refetchOnWindowFocus: false,
    refetchInterval: query => byDistance || (query.state.data?.pages.length === 1 &&
      (deals || status !== 'ended' || query.state.data.pages[0].items.some(item => item.outcome === 'unknown'))) ? 60_000 : false,
    queryFn: async ({ pageParam, signal }) => {
      const page = new URLSearchParams(signature)
      if (byDistance) {
        const items: FeedItem[] = []
        let cursor: string | null = null
        page.set('limit', '60')
        do {
          if (cursor) page.set('cursor', cursor)
          const result: FeedPage = await fetchJson('/api/items?' + page, signal)
          items.push(...result.items)
          cursor = result.nextCursor
        } while (cursor)
        return { items, nextCursor: null }
      }
      if (pageParam) page.set('cursor', pageParam)
      else if (!deals && filtered) page.set('summary', '1')
      return fetchJson<FeedPage>(`/api/${endpoint}?${page}`, signal)
    },
    getNextPageParam: page => page.nextCursor,
  })
  const items = useMemo(() => {
    const seen = new Set<number>()
    const lots = (query.data?.pages.flatMap(page => page.items) ?? []).filter(item => {
      if (seen.has(item.id)) return false
      seen.add(item.id)
      return true
    })
    if (!byDistance || !home) return lots
    const distances = lots.map(item => ({ item, km: item.pickupPoint ? haversineKm(home, item.pickupPoint) : Infinity }))
      .filter(({ km }) => limitKm === null || km <= limitKm)
    if (nearest) distances.sort((a, b) => a.km - b.km)
    return distances.map(({ item }) => item)
  }, [query.data, byDistance, home, limitKm, nearest])

  const viewKey = JSON.stringify([signature, nearest, limitKm])
  const previous = useRef(viewKey)
  useLayoutEffect(() => {
    if (previous.current !== viewKey) window.scrollTo(0, 0)
    previous.current = viewKey
  }, [viewKey])
  const summary = query.data?.pages[0]?.summary
  const canLoadMore = query.hasNextPage && !query.isFetching && !query.isFetchNextPageError
  const busy = query.isPending || query.isFetchingNextPage

  return <div className="shell">
    <main className="container">
      <div ref={above}>
        {header}
        <BrowseNav local={local} />
        <section className={deals ? 'hero' : 'hero feed-hero'}>
          <h1>{t(deals ? 'dealsTitle' : 'heading')}</h1>
          <p className={deals ? undefined : 'feed-intro'}>{t(deals ? 'dealsIntro' : 'intro')}</p>
          {deals && <p className="hero-note">{t('dealsFeesNote')}</p>}
        </section>
        {deals ? <div className="deals-bar">
          <label className="toggle">
            <input type="checkbox" role="switch" checked={includeLow} onChange={event => navigate({ low: event.currentTarget.checked ? '1' : null })} />
            <span><strong>{t('includeLow')}</strong><small>{t('includeLowHelp')}</small></span>
          </label>
          <a className="text-button" href={updatedUrl({ deals: null, account: 'list' })} onClick={event => {
            if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
            event.preventDefault()
            navigate({ deals: null, account: 'list', low: null })
          }}>{t('dealAlertsLink')}</a>
        </div> : <>
        <div className="controls">
          <div className="status-switch" role="group" aria-label={t('auctionStatus')}>
            {statuses.map(value => <button key={value} type="button" aria-pressed={status === value}
              onClick={() => navigate({ status: value === 'active' ? null : value })}>{t(value)}</button>)}
          </div>
          <SearchField value={search} t={t} />
          <button type="button" className="filter-button" aria-expanded={showFilters} aria-controls={showFilters ? 'filters' : undefined}
            onClick={() => navigate({ filters: showFilters ? null : '1' }, true)}>
            <span className="filter-icon" aria-hidden="true" />{t('filters')}{numberOfFilters > 0 && <span className="filter-count">{numberOfFilters}</span>}
          </button>
        </div>
        {showFilters && <FilterPanel status={status} params={params} t={t} />}
        <div className={filtered ? 'results-bar filtered' : 'results-bar'}>
          <div className="results-text">
            <SyncIndicator locale={local} />
            {summary && <Summary summary={summary} locale={local} showOutcomes={status !== 'active'} />}
          </div>
          <div className="account-actions">
            <button className="button secondary watch-search" type="button" onClick={() => navigate({ account: 'new' })}>{t('watchSearch')}</button>
            <label className="sort"><span>{t('sort')}</span>
              <select value={nearest ? 'distance' : sort} onChange={event => navigate({ sort: event.currentTarget.value })}>
                {sorts.map(value => <option key={value} value={value}>{t(status === 'ended' && (value === 'price-asc' || value === 'price-desc')
                  ? (value === 'price-asc' ? 'soldPriceAscending' : 'soldPriceDescending') : value)}</option>)}
                <option value="distance" disabled={!home}>{t('nearest')}</option>
              </select>
            </label>
          </div>
        </div>
        </>}
      </div>
      <VirtualGrid key={viewKey} items={items} locale={local} lastVisit={lastVisit} account={account}
        above={above} canLoadMore={canLoadMore} loadMore={() => { void query.fetchNextPage() }} />
      {busy && <p className="notice" role="status">{t(query.isPending ? 'loading' : 'loadingMore')}</p>}
      {(query.isError && (!query.data || query.isFetchNextPageError)) && <div className="notice" role="alert">
        {t('feedError')} <button className="text-button" type="button" onClick={() => void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch())}>{t('retry')}</button>
      </div>}
      {!items.length && query.data && !busy && !canLoadMore && !query.isFetchNextPageError && <div className="notice empty">
        <strong>{t(deals ? 'noDeals' : 'noLots')}</strong>
        <p>{t(deals ? 'noDealsHelp' : 'noLotsHelp')}</p>
        {deals && !includeLow && <button className="button secondary" type="button" onClick={() => navigate({ low: '1' })}>{t('includeLow')}</button>}
      </div>}
    </main>
    {detail && <LotDialog key={detail} id={detail} locale={local} language={language} account={account} />}
  </div>
}
