import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useInfiniteQuery, useQuery, type InfiniteData } from '@tanstack/react-query'
import { useWindowVirtualizer } from '@tanstack/react-virtual'
import { defaultSort, sorts, statuses, warningTags, type FeedFacets, type FeedItem, type FeedPage,
  type FeedStatus, type SearchSummary, type SyncStatus } from '../shared/feed'
import { locale, type Language, type Locale } from './i18n'
import { LotCard, LotDialog } from './ItemView'
import { fetchJson, navigate, readLocal, useParams, writeLocal } from './navigation'

const hiddenKey = 'auction-feed-hidden'
const visitKey = 'auction-feed-last-visit'
const colours = '(prefers-color-scheme: dark)'

function SearchBox({ value, t }: { value: string; t: Locale['t'] }) {
  const [draft, setDraft] = useState(value)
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
      value={draft} maxLength={200} onChange={event => setDraft(event.currentTarget.value)} />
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

function FacetSelect({ value, options, fallback, update, label }: {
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

const filterKeys = ['category', 'county', 'maxPrice', 'shipping', 'warning'] as const

function FilterPanel({ status, params, t }: { status: FeedStatus; params: URLSearchParams; t: Locale['t'] }) {
  const { data } = useQuery({
    queryKey: ['facets', status], staleTime: 120_000,
    queryFn: ({ signal }) => fetchJson<FeedFacets>(`/api/facets?status=${status}`, signal),
  })
  const warnings = params.getAll('warning')
  const maxPrice = params.get('maxPrice') ?? ''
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
      <label className="check shipping"><input type="checkbox" checked={params.get('shipping') === '1'}
        onChange={event => navigate({ shipping: event.currentTarget.checked ? '1' : null })} />{t('shippingOnly')}</label>
    </div>
    <div className="filter-bottom">
      <fieldset><legend>{t('warnings')}</legend>
        <div className="checks">{warningTags.map(tag => <label key={tag} className="check">
          <input type="checkbox" checked={warnings.includes(tag)} onChange={event => navigate({ warning: event.currentTarget.checked
            ? [...warnings, tag] : warnings.filter(warning => warning !== tag) })} />{t(tag)}
        </label>)}</div>
      </fieldset>
      <button className="text-button" type="button" onClick={() => navigate(Object.fromEntries(filterKeys.map(key => [key, null])))}>{t('reset')}</button>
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
  const { t, timestamp } = locale
  const status = useQuery({
    queryKey: ['sync'], queryFn: ({ signal }) => fetchJson<SyncStatus>('/api/status', signal),
    refetchInterval: 60_000,
  })
  const last = Math.max(0, ...(status.data?.sync.map(source => source.last_success_at ?? 0) ?? []))
  const failures = status.data?.sync.reduce((sum, source) => sum + source.consecutive_failures, 0) ?? 0
  if (status.isPending) return null
  return <p className="sync" role="status">
    <span className={`sync-dot ${failures || status.isError ? 'issue' : last ? 'ok' : ''}`} aria-hidden="true" />
    {status.isError ? t('syncUnavailable') : last ? t('synced', { date: timestamp(last) }) : t('syncPending')}
    {!!failures && <> · {failures === 1 ? t('oneSyncFailure') : t('syncFailure', { count: failures })}</>}
  </p>
}

function useHidden() {
  const [ids, setIds] = useState(() => {
    const stored = readLocal<unknown>(hiddenKey, [])
    return new Set<number>(Array.isArray(stored) ? stored.filter(id => Number.isSafeInteger(id)) : [])
  })
  const [undo, setUndo] = useState<number | null>(null)
  useEffect(() => {
    if (undo === null) return
    const timer = setTimeout(() => setUndo(null), 6_000)
    return () => clearTimeout(timer)
  }, [undo])
  function toggle(id: number) {
    const next = new Set(ids)
    if (next.delete(id)) setUndo(null)
    else {
      next.add(id)
      setUndo(id)
    }
    setIds(next)
    writeLocal(hiddenKey, [...next])
  }
  return { ids, undo, toggle }
}

function useVisit() {
  const [last] = useState(() => readLocal<number>(visitKey, 0))
  useEffect(() => { writeLocal(visitKey, Date.now()) }, [])
  return last
}

function VirtualGrid({ items, locale, hidden, lastVisit, above, loadMore, canLoadMore }: {
  items: FeedItem[]; locale: Locale; hidden: ReturnType<typeof useHidden>; lastVisit: number;
  above: React.RefObject<HTMLElement | null>; loadMore: () => void; canLoadMore: boolean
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
  const grid = useWindowVirtualizer({ count: rows, estimateSize: () => 326, gap: 16, overscan: 3, scrollMargin: top })
  const virtualRows = grid.getVirtualItems()
  const tail = virtualRows.at(-1)?.index ?? -1
  useEffect(() => {
    if (canLoadMore && tail >= rows - 2) loadMore()
  }, [tail, rows, canLoadMore, loadMore])
  return <div ref={list} className="lots" style={{ height: grid.getTotalSize() }}>
    {virtualRows.map(row => <div key={row.key} className="lot-row" data-index={row.index} ref={grid.measureElement}
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, transform: `translateY(${row.start - top}px)` }}>
      {items.slice(row.index * columns, (row.index + 1) * columns).map(item => <LotCard key={item.id} item={item} locale={locale}
        isNew={item.status === 'active' && lastVisit > 0 && item.firstSeen > lastVisit}
        hidden={hidden.ids.has(item.id)} onHide={() => hidden.toggle(item.id)} />)}
    </div>)}
  </div>
}

export function Feed() {
  const params = useParams()
  const language: Language = params.get('lang') === 'en' ? 'en' : 'sv'
  const local = useMemo(() => locale(language), [language])
  const { t } = local
  const [systemDark, setSystemDark] = useState(() => window.matchMedia(colours).matches)
  const theme = params.get('theme')
  const dark = theme === null ? systemDark : theme === 'dark'
  useEffect(() => {
    const media = window.matchMedia(colours)
    const update = (event: MediaQueryListEvent) => setSystemDark(event.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    document.documentElement.lang = language
    document.title = t('heading')
  }, [dark, language, t])

  const requestedStatus = params.get('status')
  const status = statuses.find(value => value === requestedStatus) ?? 'active'
  const sort = sorts.find(value => value === params.get('sort')) ?? defaultSort(status)
  const search = params.get('q') ?? ''
  const numberOfFilters = filterKeys.reduce((count, key) => count + params.getAll(key).filter(Boolean).length, 0)
  const filtered = Boolean(search.trim() || numberOfFilters)
  const showHidden = params.get('hidden') === '1'
  const showFilters = params.get('filters') === '1'
  const detail = params.get('item')
  const hidden = useHidden()
  const lastVisit = useVisit()
  const above = useRef<HTMLDivElement>(null)

  const request = new URLSearchParams({ status, sort })
  if (search) request.set('q', search)
  for (const key of filterKeys) for (const value of params.getAll(key)) if (value) request.append(key, value)
  const signature = request.toString()
  const query = useInfiniteQuery<FeedPage, Error, InfiniteData<FeedPage, string | null>, string[], string | null>({
    queryKey: ['lots', signature], initialPageParam: null as string | null, staleTime: 30_000,
    refetchOnWindowFocus: false,
    refetchInterval: query => query.state.data?.pages.length === 1 &&
      (status !== 'ended' || query.state.data.pages[0].items.some(item => item.outcome === 'unknown')) ? 60_000 : false,
    queryFn: ({ pageParam, signal }) => {
      const page = new URLSearchParams(signature)
      if (pageParam) page.set('cursor', pageParam)
      else if (filtered) page.set('summary', '1')
      return fetchJson<FeedPage>(`/api/items?${page}`, signal)
    },
    getNextPageParam: page => page.nextCursor,
  })
  const items = useMemo(() => {
    const seen = new Set<number>()
    return (query.data?.pages.flatMap(page => page.items) ?? []).filter(item => {
      if (seen.has(item.id) || showHidden !== hidden.ids.has(item.id)) return false
      seen.add(item.id)
      return true
    })
  }, [query.data, showHidden, hidden.ids])

  const previous = useRef(signature)
  useLayoutEffect(() => {
    if (previous.current !== signature) window.scrollTo(0, 0)
    previous.current = signature
  }, [signature])
  const summary = query.data?.pages[0]?.summary
  const canLoadMore = query.hasNextPage && !query.isFetching && !query.isFetchNextPageError && (!showHidden || items.length < hidden.ids.size)
  const busy = query.isPending || query.isFetchingNextPage

  return <div className="shell">
    <main className="container">
      <div ref={above}>
        <header className="site-header">
          <div className="brand"><div className="brand-icon" aria-hidden="true"><i /><i /><i /></div>{t('brand')}</div>
          <div className="preferences">
            <div className="language" role="group" aria-label={t('language')}>
              {(['sv', 'en'] as const).map(value => <button key={value} type="button" aria-label={t(value)} title={t(value)}
                aria-pressed={language === value} onClick={() => navigate({ lang: value === 'sv' ? null : value }, true)}>{value.toUpperCase()}</button>)}
            </div>
            <button type="button" className="icon-button theme" title={t(dark ? 'light' : 'dark')} aria-label={t(dark ? 'light' : 'dark')}
              onClick={() => navigate({ theme: dark ? 'light' : 'dark' }, true)}>{dark ? '☼' : '◐'}</button>
          </div>
        </header>
        <section className="hero">
          <h1>{t('heading')}</h1>
          <p>{t('intro')}</p>
        </section>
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
        <div className="results-bar">
          <div className="results-text">
            <SyncIndicator locale={local} />
            {summary && <Summary summary={summary} locale={local} showOutcomes={status !== 'active'} />}
            {(hidden.ids.size > 0 || showHidden) && <label className="check hidden-toggle"><input type="checkbox" checked={showHidden}
              onChange={event => navigate({ hidden: event.currentTarget.checked ? '1' : null })} />
              {t('showHidden', { count: hidden.ids.size })}</label>}
          </div>
          <label className="sort"><span>{t('sort')}</span>
            <select value={sort} onChange={event => navigate({ sort: event.currentTarget.value })}>
              {sorts.map(value => <option key={value} value={value}>{t(status === 'ended' && (value === 'price-asc' || value === 'price-desc')
                ? (value === 'price-asc' ? 'soldPriceAscending' : 'soldPriceDescending') : value)}</option>)}
            </select>
          </label>
        </div>
      </div>
      <VirtualGrid key={`${signature}/${showHidden}`} items={items} locale={local} hidden={hidden} lastVisit={lastVisit}
        above={above} canLoadMore={canLoadMore} loadMore={() => { void query.fetchNextPage() }} />
      {busy && <p className="notice" role="status">{t(query.isPending ? 'loading' : 'loadingMore')}</p>}
      {(query.isError && (!query.data || query.isFetchNextPageError)) && <div className="notice" role="alert">
        {t('feedError')} <button className="text-button" type="button" onClick={() => void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch())}>{t('retry')}</button>
      </div>}
      {!items.length && query.data && !busy && !canLoadMore && !query.isFetchNextPageError && <div className="notice empty">
        <strong>{t(showHidden ? 'noHidden' : 'noLots')}</strong>
        {!showHidden && <p>{t('noLotsHelp')}</p>}
      </div>}
      <footer className="footer"><p>{t('unofficial')}</p></footer>
    </main>
    {hidden.undo !== null && <div className="toast" role="status">{t('hiddenNotice')}
      <button className="text-button" type="button" onClick={() => hidden.toggle(hidden.undo!)}>{t('undo')}</button>
    </div>}
    {detail && <LotDialog key={detail} id={detail} locale={local} language={language} />}
  </div>
}
