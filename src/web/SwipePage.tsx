import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { FeedItem } from '../shared/feed'
import { useFavoriteIds } from './Favorites'
import type { Locale } from './i18n'
import { Image, itemTitle, PhotoArrows, Price, Timing } from './ItemView'
import { accountRequest, collectPages, navigate, readLocal, updatedUrl, useParams, writeLocal } from './navigation'
import { CardValuation } from './Valuation'

export const swipeKey = 'auction-swipe'
interface Choice { id: number; like: boolean; added?: boolean }
const swipeDistance = 90

function shuffled<T>(values: T[]) {
  const result = [...values]
  for (let i = result.length - 1; i > 0; i--) {
    const other = Math.floor(Math.random() * (i + 1))
    ;[result[i], result[other]] = [result[other], result[i]]
  }
  return result
}

function SwipeCard({ item, locale, onChoose }: { item: FeedItem; locale: Locale; onChoose: (like: boolean) => void }) {
  const { t } = locale
  const [photo, setPhoto] = useState(0)
  const [drag, setDrag] = useState(0)
  const start = useRef<number | null>(null)
  const end = (event: PointerEvent) => {
    if (start.current === null) return
    const moved = event.type === 'pointerup' ? event.clientX - start.current : 0
    start.current = null
    setDrag(0)
    if (Math.abs(moved) >= swipeDistance) onChoose(moved > 0)
  }
  return <article className="swipe-card" style={{ transform: `translateX(${drag}px) rotate(${drag / 25}deg)`, transition: drag ? 'none' : undefined }}
    onPointerDown={event => {
      if (event.button || (event.target as Element).closest('button, a')) return
      start.current = event.clientX
      event.currentTarget.setPointerCapture(event.pointerId)
    }}
    onPointerMove={event => { if (start.current !== null) setDrag(event.clientX - start.current) }}
    onPointerUp={end} onPointerCancel={end}>
    <div className="swipe-photo">
      <Image key={photo} src={item.images[photo] ?? item.thumbnailUrl} fallback={item.thumbnailUrl} eager locale={locale} />
      <PhotoArrows count={item.images.length} index={photo} onChange={setPhoto} locale={locale} />
      {Math.abs(drag) > 25 && <span className={`swipe-verdict ${drag > 0 ? 'yes' : 'no'}`} aria-hidden="true">{t(drag > 0 ? 'swipeSave' : 'swipePass')}</span>}
    </div>
    <div className="swipe-info">
      <span className="timing active"><Timing item={item} locale={locale} /></span>
      <h2>{itemTitle(item, locale)}</h2>
      <p className="swipe-place">{item.pickupAddress ?? item.address}</p>
      <Price item={item} locale={locale} />
      <CardValuation item={item} locale={locale} />
      <a href={updatedUrl({ item: String(item.id) })} onClick={event => {
        if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        navigate({ item: String(item.id) }, false, true)
      }}>{t('swipeMore')} →</a>
    </div>
  </article>
}

export default function SwipePage({ account, locale }: { account?: string; locale: Locale }) {
  const { t, money } = locale
  const dialogOpen = useParams().has('item')
  const queries = useQueryClient()
  const favorites = useFavoriteIds(account)
  const query = useQuery({
    queryKey: ['swipe-items'], staleTime: 5 * 60_000, refetchOnWindowFocus: false,
    queryFn: ({ signal }) => collectPages<FeedItem>('map', signal),
  })
  // A new random order for each visit, kept while swiping.
  const deck = useMemo(() => shuffled(query.data ?? []), [query.data])
  const [choices, setChoices] = useState<Choice[]>(() => {
    const saved = readLocal<Choice[]>(swipeKey, [])
    return Array.isArray(saved) ? saved : []
  })
  const [error, setError] = useState<'favorite_limit' | 'account_error'>()
  useEffect(() => { writeLocal(swipeKey, choices) }, [choices])

  const seen = new Set(choices.map(choice => choice.id))
  const remaining = deck.filter(item => !seen.has(item.id) && (item.endsAt === null || item.endsAt > Date.now()))
  const item = remaining[0]
  const byId = new Map(deck.map(entry => [entry.id, entry]))
  const liked = choices.filter(choice => choice.like).flatMap(choice => byId.get(choice.id) ?? []).reverse()

  const favorite = async (id: number, method: 'PUT' | 'DELETE') => {
    try {
      await accountRequest('account/favorites/' + id, method)
      await Promise.all([
        queries.invalidateQueries({ queryKey: ['favorite-ids', account] }),
        queries.invalidateQueries({ queryKey: ['favorites', account] }),
      ])
    } catch (reason) {
      setError(reason instanceof Error && reason.message === 'favorite_limit' ? 'favorite_limit' : 'account_error')
    }
  }
  const choose = (like: boolean) => {
    if (!item) return
    setError(undefined)
    // Remember whether the swipe created the favourite, so undo never removes an older one.
    const added = like && !!account && !Object.hasOwn(favorites.data ?? {}, item.id)
    setChoices(previous => [...previous, { id: item.id, like, added }])
    if (added) void favorite(item.id, 'PUT')
  }
  const undo = () => {
    const last = choices.at(-1)
    if (!last) return
    setError(undefined)
    setChoices(choices.slice(0, -1))
    if (last.added && account) void favorite(last.id, 'DELETE')
  }
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (dialogOpen || event.repeat || event.ctrlKey || event.metaKey || event.altKey
        || (event.target as Element).closest('input, select, textarea')) return
      if (event.key === 'ArrowLeft') choose(false)
      else if (event.key === 'ArrowRight') choose(true)
      else if (event.key === 'Backspace') undo()
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  if (query.isPending) return <p className="notice" role="status">{t('loading')}</p>
  if (query.isError) return <p className="notice" role="alert">{t('account_error')}{' '}
    <button className="text-button" onClick={() => void query.refetch()}>{t('retry')}</button></p>
  return <section className="swipe" aria-label={t('swipe')}>
    <p className="swipe-help">{t('swipeHelp')} <span className="swipe-keys">{t('swipeKeys')}</span> <span className="swipe-count">{t('swipeLeft', { count: remaining.length })}</span></p>
    {item ? <div className="swipe-stack"><SwipeCard key={item.id} item={item} locale={locale} onChoose={choose} /></div>
      : <div className="notice"><p>{t('swipeDone')}</p>
        <button className="button secondary" type="button" onClick={() => setChoices(choices.filter(choice => choice.like))}>{t('swipeRestart')}</button></div>}
    {/* Fetch the next picture early so the following card appears at once. */}
    {remaining[1]?.images[0] && <link rel="preload" as="image" href={remaining[1].images[0]} />}
    <div className="swipe-actions">
      <button className="swipe-no" type="button" disabled={!item} onClick={() => choose(false)}>✕ {t('swipePass')}</button>
      <button className="swipe-undo" type="button" disabled={!choices.length} onClick={undo}>↶ {t('swipeUndo')}</button>
      <button className="swipe-yes" type="button" disabled={!item || (!!account && favorites.isPending)} onClick={() => choose(true)}>★ {t('swipeSave')}</button>
    </div>
    {error && <p className="form-message error" role="alert">{t(error)}</p>}
    {!account && <p className="swipe-note">{t('swipeSignIn')}{' '}
      <button className="text-button" type="button" onClick={() => navigate({ login: '1', item: null })}>{t('signIn')}</button></p>}
    {liked.length > 0 && <div className="swipe-liked">
      <h2>{t('swipeLiked', { count: liked.length })}</h2>
      <ul>{liked.map(entry => <li key={entry.id}>
        <a href={updatedUrl({ item: String(entry.id) })} onClick={event => {
          if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
          event.preventDefault()
          navigate({ item: String(entry.id) }, false, true)
        }}>
          {entry.thumbnailUrl && <img src={entry.thumbnailUrl} alt="" loading="lazy" />}
          <span>{itemTitle(entry, locale)}</span>
          <strong>{entry.bid ? money(entry.bid) : entry.startPrice === null ? '' : money(entry.startPrice)}</strong>
        </a>
      </li>)}</ul>
    </div>}
  </section>
}
