import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AccountPanel, Login } from './Account'
import { Feed } from './Feed'
import { BrowseNav } from './BrowseNav'
import { FavoritesPage } from './Favorites'
import { LotCard, LotDialog } from './ItemView'
import { Privacy, Unsubscribe } from './Privacy'
import { setHomePoint } from './homePoint'
import { locale, type Language } from './i18n'
import { accountRequest, fetchJson, navigate, updatedUrl, useParams } from './navigation'

interface Session { turnstileSiteKey: string | null; account: { email: string; language: Language } | null }
const colours = '(prefers-color-scheme: dark)'
const sessionKey = ['session']
const MapPage = lazy(() => import('./MapPage'))
const SwipePage = lazy(() => import('./SwipePage'))
const fragmentToken = (key: string) => new URLSearchParams(location.hash.slice(1)).get(key)

export function App() {
  const params = useParams()
  const queries = useQueryClient()
  const session = useQuery({
    queryKey: sessionKey, staleTime: 30_000,
    queryFn: ({ signal }) => fetchJson<Session>('/api/auth/session', signal),
  })
  const account = session.data?.account
  const requested = params.get('lang')
  const language = requested === 'en' || requested === 'sv' ? requested : account?.language ?? 'sv'
  const local = useMemo(() => locale(language), [language])
  const { t } = local
  const [systemDark, setSystemDark] = useState(() => matchMedia(colours).matches)
  const [token, setToken] = useState(() => fragmentToken('login'))
  const [unsubscribe, setUnsubscribe] = useState(() => fragmentToken('unsubscribe'))
  const [preferenceError, setPreferenceError] = useState(false)
  const theme = params.get('theme')
  const dark = theme === null ? systemDark : theme === 'dark'
  useEffect(() => {
    const media = matchMedia(colours)
    const update = (event: MediaQueryListEvent) => setSystemDark(event.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    document.documentElement.lang = language
    document.title = t('brand') + ' · ' + t('unofficial')
  }, [dark, language, t])
  useEffect(() => {
    const readFragment = () => {
      const value = fragmentToken('login')
      const optOut = fragmentToken('unsubscribe')
      if (!value && !optOut) return
      if (value) setToken(value)
      if (optOut) setUnsubscribe(optOut)
      history.replaceState(history.state, '', location.pathname + location.search)
    }
    readFragment()
    window.addEventListener('hashchange', readFragment)
    return () => window.removeEventListener('hashchange', readFragment)
  }, [])
  useEffect(() => {
    const expired = () => { void queries.invalidateQueries({ queryKey: sessionKey }) }
    window.addEventListener('session-expired', expired)
    return () => window.removeEventListener('session-expired', expired)
  }, [queries])
  const setLanguage = async (value: Language) => {
    navigate({ lang: value }, true)
    setPreferenceError(false)
    if (!account || value === account.language) return
    try {
      await accountRequest('account/language', 'PATCH', { language: value })
      await queries.invalidateQueries({ queryKey: sessionKey })
    } catch { setPreferenceError(true) }
  }
  const accountPage = params.has('account')
  const view = params.get('view')
  const detail = params.get('item')
  const signInPage = Boolean(token || params.has('login') || (!account && (view === 'favorites' || accountPage)))
  // The home link keeps only the visitor's language and theme choices.
  const homeParams = new URLSearchParams()
  for (const key of ['lang', 'theme']) { const value = params.get(key); if (value) homeParams.set(key, value) }
  const home = '/' + (homeParams.size ? '?' + homeParams : '')
  const header = <header className="site-header">
    <a className="brand" href={home} aria-label={t('homeLink')} onClick={event => {
      if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      setToken(null)
      history.pushState(null, '', home)
      window.dispatchEvent(new Event('feed-url'))
      window.scrollTo(0, 0)
    }}><span className="brand-icon" aria-hidden="true"><i /><i /><i /></span>{t('brand')}</a>
    <div className="preferences">
      {!signInPage && !accountPage && <button className="text-button account-nav" type="button"
        onClick={() => navigate(account ? { account: 'list', item: null } : { login: '1', item: null })}>{t(account ? 'accountNav' : 'signIn')}</button>}
      <div className="language" role="group" aria-label={t('language')}>
        {(['sv', 'en'] as const).map(value => <button key={value} type="button" aria-label={t(value)} title={t(value)}
          aria-pressed={language === value} onClick={() => void setLanguage(value)}>{value.toUpperCase()}</button>)}
      </div>
      <button type="button" className="icon-button theme" title={t(dark ? 'light' : 'dark')} aria-label={t(dark ? 'light' : 'dark')}
        onClick={() => navigate({ theme: dark ? 'light' : 'dark' }, true)}>{dark ? '☼' : '◐'}</button>
    </div>
  </header>
  const pageHeader = <>{header}
    {preferenceError && <p className="form-message error" role="alert">{t('account_error')}</p>}</>
  const footer = <footer className="container site-footer">
    <span>{t('unofficial')}</span>
    <a href={updatedUrl({ view: 'privacy', account: null, login: null, item: null, deals: null })} onClick={event => {
      if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      navigate({ view: 'privacy', account: null, login: null, item: null, deals: null })
    }}>{t('privacy')}</a>
  </footer>
  const endSession = async (remove = false) => {
    await (remove ? accountRequest('account/profile', 'DELETE') : accountRequest('auth/logout', 'POST'))
    if (remove) {
      setHomePoint(null)
      try {
        for (const key of Object.keys(localStorage)) {
          if (key === 'auction-home-point' || key === 'auction-swipe' || key === 'auction-feed-last-visit' || key.startsWith('auction-vehicle-name:')) {
            localStorage.removeItem(key)
          }
        }
      } catch { /* Storage can be disabled by the browser. */ }
    }
    queries.setQueryData<Session>(sessionKey, current => current && { ...current, account: null })
    queries.removeQueries({ predicate: query => query.queryKey[0] !== sessionKey[0] })
    navigate({ account: null, login: null, view: null, item: null }, true)
  }
  if (view === 'privacy' || view === 'unsubscribe') return <>
    <main className="container">{pageHeader}{view === 'privacy' ? <Privacy local={local} />
      : <Unsubscribe key={unsubscribe} token={unsubscribe} local={local} />}</main>
    {footer}
  </>
  if (!signInPage && !accountPage && (view === 'favorites' || view === 'map' || view === 'swipe')) return <>
    <main className="container">
      {pageHeader}
      <BrowseNav local={local} />
      {view === 'swipe' ? <Suspense fallback={<p role="status">{t('loading')}</p>}>
        {/* Wait for the session, so a signed-in visitor's first swipe is saved to the account. */}
        {session.isPending ? <p role="status">{t('loading')}</p> : <SwipePage key={account?.email ?? ''} locale={local} account={account?.email} />}
      </Suspense> : view === 'map' ? <Suspense fallback={<p role="status">{t('loading')}</p>}><MapPage local={local} account={account?.email} /></Suspense>
        : account && <FavoritesPage local={local} account={account.email}
          renderCard={item => <LotCard item={item} locale={local} account={account.email} isNew={false} />} />}
    </main>
    {detail && <LotDialog key={detail} id={detail} locale={local} language={language} account={account?.email} />}
    {footer}
  </>
  if (!signInPage && !accountPage) return <>
    <Feed language={language} local={local} header={pageHeader} account={account?.email} />
    {footer}
  </>
  return <><main className="container">
    {pageHeader}
    {session.isPending ? <p className="notice" role="status">{t('loading')}</p>
      : session.isError ? <p className="notice" role="alert">{t('account_error')}{' '}
        <button className="text-button" onClick={() => void session.refetch()}>{t('retry')}</button>
      </p> : signInPage ? <Login token={token} onToken={setToken} language={language} local={local} dark={dark}
        siteKey={session.data?.turnstileSiteKey ?? null} onSignIn={async () => {
          await queries.invalidateQueries({ queryKey: sessionKey })
          navigate({ login: null }, true)
        }} /> : account && <AccountPanel email={account.email} local={local}
        onSignOut={() => endSession()} onDelete={() => endSession(true)} />}
  </main>{footer}</>
}
