import { useEffect, useId, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { FavoriteItem } from '../shared/planning'
import { stockholmDay } from '../shared/stockholm'
import { distanceLabel, useHomePoint } from './homePoint'
import type { Locale } from './i18n'
import { accountRequest, collectPages, fetchJson, navigate, updatedUrl } from './navigation'

const favoriteKey = (account?: string) => ['favorite-ids', account]

export function useFavoriteIds(account?: string) {
  return useQuery({
    queryKey: favoriteKey(account), enabled: !!account, staleTime: 60_000,
    queryFn: ({ signal }) => fetchJson<Record<number, number | null>>('/api/account/favorite-ids', signal),
  })
}

function useFavoriteChange(id: number, account: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (change: { method: 'PUT' | 'DELETE' } | { method: 'PATCH'; maxPrice: number | null }) =>
      accountRequest('account/favorites/' + id, change.method, change.method === 'PATCH' ? { maxPrice: change.maxPrice } : undefined),
    onSuccess: async (_result, change) => {
      await client.cancelQueries({ queryKey: favoriteKey(account) })
      client.setQueryData<Record<number, number | null>>(favoriteKey(account), previous => {
        const next = { ...previous }
        if (change.method === 'DELETE') delete next[id]
        else if (change.method === 'PATCH') next[id] = change.maxPrice
        else next[id] ??= null
        return next
      })
      await Promise.all([
        client.invalidateQueries({ queryKey: favoriteKey(account) }),
        client.invalidateQueries({ queryKey: ['favorites', account] }),
      ])
    },
  })
}

export function FavoriteStar({ id, account, local }: { id: number; account: string; local: Locale }) {
  const favorites = useFavoriteIds(account)
  const saved = Object.hasOwn(favorites.data ?? {}, id)
  const change = useFavoriteChange(id, account)
  const label = local.t(saved ? 'removeFavorite' : 'addFavorite')
  return <>
    <button className="icon-button favorite-star" disabled={favorites.isPending || change.isPending} type="button" aria-label={label}
      title={label} aria-pressed={saved} onClick={() => change.mutate({ method: saved ? 'DELETE' : 'PUT' })}>
      <span aria-hidden="true">{saved ? '★' : '☆'}</span>
    </button>
    {change.isError && <span className="favorite-error" role="alert">
      {local.t(change.error instanceof Error && change.error.message === 'favorite_limit' ? 'favorite_limit' : 'account_error')}
    </span>}
  </>
}

function PriceEditor({ id, account, price, local }: { id: number; account: string; price: number | null; local: Locale }) {
  const change = useFavoriteChange(id, account)
  const savedPrice = price?.toString() ?? ''
  const [draft, setDraft] = useState(savedPrice)
  const hintId = useId()
  useEffect(() => { setDraft(savedPrice) }, [savedPrice])
  return <form className="favorite-price" onSubmit={event => {
    event.preventDefault()
    if (!change.isPending && draft !== savedPrice) change.mutate({ method: 'PATCH', maxPrice: draft ? Number(draft) : null })
  }}>
    <label className="field">{local.t('favoriteMax')}
      <input inputMode="numeric" pattern="[0-9]*" maxLength={14} value={draft} aria-describedby={hintId}
        readOnly={change.isPending} onChange={event => {
          change.reset()
          setDraft(event.currentTarget.value)
        }} />
    </label>
    <button className="button secondary" type="submit" disabled={change.isPending || draft === savedPrice}>{local.t('save')}</button>
    <span role="status">{change.isSuccess && local.t('saved')}</span>
    {change.isError && <span className="account-error" role="alert">{local.t('account_error')}</span>}
    <small id={hintId} className="favorite-price-hint">{local.t('favoriteMaxHelp')}</small>
  </form>
}

export function FavoriteMax({ id, account, local }: { id: number; account: string; local: Locale }) {
  const { data } = useFavoriteIds(account)
  const price = data?.[id]
  return price === undefined ? null : <PriceEditor key={JSON.stringify([account, id])} id={id} account={account} price={price} local={local} />
}

export function FavoritesPage({ account, local, renderCard }: {
  account: string; local: Locale; renderCard: (item: FavoriteItem) => React.ReactNode
}) {
  const query = useQuery({
    queryKey: ['favorites', account], refetchInterval: 60_000,
    queryFn: ({ signal }) => collectPages<FavoriteItem>('account/favorites', signal),
  })
  const home = useHomePoint()
  const { t } = local
  const items = query.data ?? []
  const active = items.filter(item => item.status === 'active')
    .sort((a, b) => (a.endsAt ?? Infinity) - (b.endsAt ?? Infinity))
  const ended = items.filter(item => item.status === 'ended').sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
  const trips = new Map<string, FavoriteItem[]>()
  for (const item of active) {
    const key = item.pickupAddress && item.pickupDate !== null
      ? JSON.stringify([item.pickupAddress.toLocaleLowerCase('sv-SE'), stockholmDay(item.pickupDate)])
      : String(item.id)
    const group = trips.get(key) ?? []
    group.push(item)
    trips.set(key, group)
  }
  const sortedTrips = [...trips.values()].sort((a, b) => (a[0].pickupDate ?? Infinity) - (b[0].pickupDate ?? Infinity))
  return <>
    <h1 className="planning-title">{t('favorites')}</h1>
    {query.isPending && <p role="status">{t('loading')}</p>}
    {query.isError && <p role="alert">{t('feedError')} <button className="text-button" onClick={() => void query.refetch()}>{t('retry')}</button></p>}
    {query.data && !items.length && <p>{t('noFavorites')}</p>}
    {!!sortedTrips.length && <section className="trip-section">
      <h2>{t('worthDrive')}</h2>
      <div className="trip-grid">{sortedTrips.map(group => {
        const first = group[0]
        const label = distanceLabel(home, group.find(item => item.pickupPoint)?.pickupPoint ?? null, local)
        const sum = group.reduce((total, item) => total + Math.max(0, item.bid ?? 0), 0)
        return <section className="trip" key={first.id}>
          <h3>{first.pickupDate === null ? t('pickupDateUnknown') : local.date(first.pickupDate)}</h3>
          <p>{first.pickupAddress ?? t('pickupPlaceUnknown')}{label && ' · ' + label}</p>
          <p>{t('tripBids', { count: group.length, total: local.money(sum) })}</p>
          <ul>{group.map(item => <li key={item.id}>
            <a href={updatedUrl({ item: String(item.id) })} onClick={event => {
              if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
              event.preventDefault()
              navigate({ item: String(item.id) }, false, true)
            }}>{item.title ?? t('lot', { number: item.lotNumber ?? item.id })}</a>
          </li>)}</ul>
        </section>
      })}</div>
    </section>}
    {([['active', active], ['ended', ended]] as const).map(([status, lots]) => lots.length > 0 && <section key={status} className="favorite-section">
      <h2>{t(status)}</h2>
      <div className="favorite-grid">{lots.map(item => <div key={item.id}>
        {renderCard(item)}
        {status === 'active' && <FavoriteMax id={item.id} account={account} local={local} />}
      </div>)}</div>
    </section>)}
  </>
}
