import { useEffect, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { warningTags, type FeedFacets } from '../shared/feed'
import { searchFromParams, searchParams, type SavedSearch, type SearchForm } from '../shared/savedSearch'
import type { DealPreferences } from '../shared/valuation'
import type { MailPreferences } from '../shared/planning'
import { FacetSelect } from './Feed'
import type { Language, Locale, Message } from './i18n'
import { accountRequest, fetchJson, navigate, useParams } from './navigation'
import { Turnstile } from './Turnstile'

function message(error: unknown): Message {
  const key = error instanceof Error ? error.message : ''
  switch (key) {
    case 'mail_unavailable': case 'mail_failed': case 'mail_limit': case 'search_limit':
    case 'challenge_failed': case 'account_limit': case 'rate_limited':
    case 'invalid_search': case 'invalid_link': case 'invalid_deal_preferences': return key
    default: return 'account_error'
  }
}

// Seconds left before a send button may be used again.
function useCooldown(duration: number) {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    if (!seconds) return
    const timer = setTimeout(() => setSeconds(seconds - 1), 1000)
    return () => clearTimeout(timer)
  }, [seconds])
  return [seconds, () => setSeconds(duration)] as const
}

const searchFields = { name: 'searchName', q: 'searchWords', exclude: 'excludedWords' } as const

export function Login({ token, onToken, onSignIn, language, local, siteKey, dark }: {
  token: string | null; onToken: (token: string | null) => void; onSignIn: () => Promise<void>;
  language: Language; local: Locale; siteKey: string | null; dark: boolean
}) {
  const { t } = local
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const [link, setLink] = useState<string>()
  const [error, setError] = useState<Message>()
  const [challenge, setChallenge] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [wait, startWait] = useCooldown(60)
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setSent(false)
    setLink(undefined)
    setError(undefined)
    try {
      if (token) {
        await accountRequest('auth/confirm', 'POST', { token })
        await onSignIn()
        onToken(null)
      } else {
        const result = await accountRequest<{ loginLink?: string }>('auth/request', 'POST', { email, language, turnstileToken: challenge })
        setLink(result.loginLink)
        setSent(true)
        startWait()
      }
    } catch (failure) {
      setError(message(failure))
    } finally {
      setBusy(false)
      if (!token && siteKey) {
        setChallenge('')
        setAttempt(previous => previous + 1)
      }
    }
  }
  return <section className="account-panel login-panel">
    <h1>{t(token ? 'confirmSignIn' : 'signIn')}</h1>
    {!token && <p>{t('signUpConsent')}{' '}<a href="?view=privacy" onClick={event => {
      event.preventDefault()
      navigate({ view: 'privacy', login: null })
    }}>{t('privacy')}</a></p>}
    <form className="account-form" onSubmit={submit}>
      {!token && <label className="field"><span>{t('emailAddress')}</span>
        <input type="email" name="email" autoComplete="email" required maxLength={254} value={email}
          onChange={event => setEmail(event.currentTarget.value)} />
      </label>}
      {!token && siteKey && <Turnstile key={attempt} siteKey={siteKey} language={language} dark={dark}
        onToken={setChallenge} onError={() => setError('challenge_failed')} />}
      <button className="action" disabled={busy || (!token && (wait > 0 || (Boolean(siteKey) && !challenge)))}>
        {token ? t('confirmSignIn') : busy ? t('sendingMail') : wait > 0 ? t('resendIn', { seconds: wait }) : t('sendLink')}
      </button>
    </form>
    {sent && <p className="mail-sent" role="status">{t('linkRequested', { email })}</p>}
    {link && <a className="text-button" href={link} onClick={event => {
      event.preventDefault()
      onToken(new URLSearchParams(new URL(link).hash.slice(1)).get('login'))
      setLink(undefined)
      setSent(false)
    }}>{t('openLocalLink')}</a>}
    {error && <p className="account-error" role="alert">{t(error)}</p>}
    <div className="account-actions">
      {!token && siteKey && error === 'challenge_failed' && !challenge && <button className="text-button" onClick={() => {
        setError(undefined)
        setAttempt(previous => previous + 1)
      }}>{t('retry')}</button>}
      {token && <button className="text-button" onClick={() => { onToken(null); setError(undefined) }}>{t('requestAnother')}</button>}
      <button className="text-button" onClick={() => {
        onToken(null)
        navigate({ login: null, account: null, view: null })
      }}>{t('backToFeed')}</button>
    </div>
  </section>
}

function Editor({ value, facets, onSave, onClose, local }: {
  value: SearchForm; facets?: FeedFacets; onSave: (form: SearchForm) => Promise<void>; onClose: () => void; local: Locale
}) {
  const { t } = local
  const [draft, setDraft] = useState(value)
  const [price, setPrice] = useState(value.maxPrice?.toString() ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Message>()
  const update = <K extends keyof SearchForm>(key: K, next: SearchForm[K]) => setDraft(previous => ({ ...previous, [key]: next }))
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(undefined)
    try { await onSave({ ...draft, maxPrice: price.length ? Number(price) : null }) }
    catch (failure) { setError(message(failure)) }
    finally { setBusy(false) }
  }
  return <form className="account-form account-editor" onSubmit={submit}>
    <h2>{t('id' in value ? 'editSearch' : 'saveSearch')}</h2>
    <p>{t('alertScope')}</p>
    <div className="editor-fields">
      {(['name', 'q', 'exclude'] as const).map(key => <label className="field" key={key}>
        <span>{t(searchFields[key])}</span>
        <input value={draft[key]} required={key === 'name'} maxLength={key === 'name' ? 80 : 200}
          onChange={event => update(key, event.currentTarget.value)} />
      </label>)}
      <label className="field"><span>{t('maxPrice')}</span>
        <input value={price} inputMode="numeric" pattern="[0-9]*" maxLength={12}
          onChange={event => setPrice(event.currentTarget.value)} />
      </label>
      <FacetSelect label={t('category')} options={facets?.categories ?? []} value={draft.category}
        fallback={t('anyCategory')} update={next => update('category', next)} />
      <FacetSelect label={t('county')} options={facets?.counties ?? []} value={draft.county}
        fallback={t('anyCounty')} update={next => update('county', next)} />
      <label className="field">{t('delivery')}
        <select value={draft.delivery} onChange={event => update('delivery', event.currentTarget.value === 'digest' ? 'digest' : 'instant')}>
          <option value="instant">{t('instantDelivery')}</option>
          <option value="digest">{t('digestDelivery')}</option>
        </select>
      </label>
    </div>
    <label className="check"><input type="checkbox" checked={draft.shipping}
      onChange={event => update('shipping', event.currentTarget.checked)} />{t('shippingOnly')}</label>
    <fieldset><legend>{t('warnings')}</legend><div className="checks">{warningTags.map(tag => <label key={tag} className="check">
      <input type="checkbox" checked={draft.warning.includes(tag)} onChange={event => update('warning', event.currentTarget.checked
        ? [...draft.warning, tag] : draft.warning.filter(value => value !== tag))} />{t(tag)}
    </label>)}</div></fieldset>
    {error && <p className="account-error" role="alert">{t(error)}</p>}
    <div className="account-actions">
      <button className="action" disabled={busy}>{t('save')}</button>
      <button className="text-button" type="button" onClick={onClose}>{t('cancel')}</button>
    </div>
  </form>
}

function DealAlertEditor({ value, searches, categories, local, onSave }: {
  value: DealPreferences; searches: SavedSearch[]; categories: FeedFacets['categories']; local: Locale
  onSave: (value: DealPreferences) => void
}) {
  const { t } = local
  const [draft, setDraft] = useState(value)
  const [threshold, setThreshold] = useState(String(value.threshold))
  const [windowMinutes, setWindow] = useState(String(value.windowMinutes))
  const [notice, setNotice] = useState<Message>()
  const [busy, setBusy] = useState(false)
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setNotice(undefined)
    setBusy(true)
    try {
      const saved = await accountRequest<DealPreferences>('account/deal-alerts', 'PUT', {
        ...draft, threshold: Number(threshold), windowMinutes: Number(windowMinutes),
      })
      onSave(saved)
      setNotice('saved')
    } catch (error) { setNotice(message(error)) }
    finally { setBusy(false) }
  }
  return <form className="account-form deal-settings" onSubmit={submit}>
    <h2>{t('underValueAlerts')}</h2>
    <label className="check"><input type="checkbox" checked={draft.enabled}
      onChange={event => setDraft({ ...draft, enabled: event.currentTarget.checked })} />{t('enableDealAlerts')}</label>
    <div className="editor-fields">
      <label className="field">{t('dealThreshold')}
        <input type="number" inputMode="numeric" min="1" max="100" required value={threshold}
          onChange={event => setThreshold(event.currentTarget.value)} />
      </label>
      <label className="field">{t('dealWindow')}
        <input type="number" inputMode="numeric" min="1" max={Number.MAX_SAFE_INTEGER} required value={windowMinutes}
          onChange={event => setWindow(event.currentTarget.value)} />
      </label>
      <label className="field">{t('savedSearchScope')}
        <select value={draft.searchId ?? ''} onChange={event => {
          const searchId = Number(event.currentTarget.value) || null
          setDraft({ ...draft, searchId, categoryId: searchId === null ? draft.categoryId : null })
        }}>
          <option value="">{t('anySavedSearch')}</option>
          {searches.map(search => <option key={search.id} value={search.id}>{search.name}</option>)}
        </select>
      </label>
      <FacetSelect label={t('category')} options={categories} value={draft.categoryId ?? ''} fallback={t('anyCategory')}
        update={value => setDraft({ ...draft, categoryId: value || null, searchId: value ? null : draft.searchId })} />
    </div>
    <div className="account-actions"><button className="action" disabled={busy}>{t('save')}</button></div>
    {notice && <p role={notice === 'saved' ? 'status' : 'alert'}>{t(notice)}</p>}
  </form>
}

function FavoriteMailSettings({ value, local, onSave }: {
  value: MailPreferences; local: Locale; onSave: (value: MailPreferences) => void
}) {
  const { t } = local
  const [minutes, setMinutes] = useState(String(value.favoriteEndMinutes))
  const [enabled, setEnabled] = useState(value.digestEnabled)
  const [mailEnabled, setMailEnabled] = useState(!value.mailOptOut)
  const [notice, setNotice] = useState<Message>()
  const [busy, setBusy] = useState(false)
  return <form className="account-form deal-settings" onSubmit={async event => {
    event.preventDefault()
    setBusy(true)
    setNotice(undefined)
    try {
      onSave(await accountRequest<MailPreferences>('account/mail-preferences', 'PUT', {
        favoriteEndMinutes: Number(minutes), digestEnabled: enabled, mailOptOut: !mailEnabled,
      }))
      setNotice('saved')
    } catch (error) { setNotice(message(error)) }
    finally { setBusy(false) }
  }}>
    <h2>{t('favoriteMailPreferences')}</h2>
    <label className="check"><input type="checkbox" checked={mailEnabled}
      onChange={event => setMailEnabled(event.currentTarget.checked)} />{t('enableNotificationMail')}</label>
    <label className="field">{t('favoriteEndMinutes')}
      <input type="number" inputMode="numeric" min="1" max="10080" required value={minutes}
        onChange={event => setMinutes(event.currentTarget.value)} />
    </label>
    <label className="check"><input type="checkbox" checked={enabled}
      onChange={event => setEnabled(event.currentTarget.checked)} />{t('enableDigest')}</label>
    <button className="action" disabled={busy}>{t('save')}</button>
    {notice && <p role={notice === 'saved' ? 'status' : 'alert'}>{t(notice)}</p>}
  </form>
}

export function AccountPanel({ email, local, onSignOut, onDelete }: {
  email: string; local: Locale; onSignOut: () => Promise<void>; onDelete: () => Promise<void>
}) {
  const { t } = local
  const params = useParams()
  const mode = params.get('account')
  const queryClient = useQueryClient()
  const [notice, setNotice] = useState<{ key: Message; error: boolean }>()
  const [busy, setBusy] = useState(false)
  const [testWait, startTestWait] = useCooldown(30)
  const searches = useQuery({
    queryKey: ['saved-searches', email],
    queryFn: ({ signal }) => fetchJson<SavedSearch[]>('/api/account/searches', signal),
  })
  const chosen = searches.data?.find(search => String(search.id) === mode)
  const draft = mode === 'new' ? searchFromParams(params) : chosen
  const facets = useQuery({
    queryKey: ['facets', 'all'], staleTime: 120_000,
    queryFn: ({ signal }) => fetchJson<FeedFacets>('/api/facets?status=all', signal),
  })
  const preferenceKey = ['deal-preferences', email]
  const preferences = useQuery({
    queryKey: preferenceKey,
    queryFn: ({ signal }) => fetchJson<DealPreferences>('/api/account/deal-alerts', signal),
  })
  const mailSettingsKey = ['mail-preferences', email]
  const mailSettings = useQuery({
    queryKey: mailSettingsKey,
    queryFn: ({ signal }) => fetchJson<MailPreferences>('/api/account/mail-preferences', signal),
  })
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['saved-searches', email] })
  const change = async (action: () => Promise<unknown>, success?: Message) => {
    setNotice(undefined)
    setBusy(true)
    try {
      await action()
      if (success) setNotice({ key: success, error: false })
    } catch (error) {
      setNotice({ key: message(error), error: true })
    } finally {
      setBusy(false)
    }
  }
  const saved = searches.data ?? []
  return <section className="account-panel">
    <div className="account-heading">
      <div><h1>{t('account')}</h1><p>{email}</p></div>
      <button type="button" className="text-button" onClick={() => navigate({ account: null, login: null })}>{t('backToFeed')}</button>
    </div>
    <div className="account-actions">
      <button className="text-button" type="button" onClick={() => navigate({ account: 'new' })}>{t('saveSearch')}</button>
      <button className="text-button" type="button" disabled={busy || testWait > 0}
        onClick={() => void change(async () => {
          await accountRequest('account/test-mail', 'POST')
          startTestWait()
        }, 'testMailSent')}>{testWait > 0 ? t('resendIn', { seconds: testWait }) : t('sendTestMail')}</button>
      <button className="text-button" type="button" disabled={busy}
        onClick={() => void change(onSignOut)}>{t('signOut')}</button>
      <button className="text-button account-error" type="button" disabled={busy} onClick={() => {
        if (window.confirm(t('deleteAccountConfirm'))) void change(onDelete)
      }}>{t('deleteAccount')}</button>
    </div>
    {notice && <p className={notice.error ? 'account-error' : 'mail-sent'} role={notice.error ? 'alert' : 'status'}>{t(notice.key)}</p>}
    {preferences.data && <DealAlertEditor
      key={saved.map(search => search.id).join(',')} value={preferences.data}
      searches={saved} categories={facets.data?.categories ?? []} local={local}
      onSave={value => queryClient.setQueryData(preferenceKey, value)} />}
    {preferences.isPending && <p role="status">{t('loading')}</p>}
    {preferences.isError && <p role="alert">{t('account_error')} <button className="text-button"
      onClick={() => void preferences.refetch()}>{t('retry')}</button></p>}
    {mailSettings.data && <FavoriteMailSettings value={mailSettings.data} local={local}
      onSave={value => queryClient.setQueryData(mailSettingsKey, value)} />}
    {mailSettings.isError && <p role="alert">{t('account_error')} <button className="text-button"
      onClick={() => void mailSettings.refetch()}>{t('retry')}</button></p>}
    <h2>{t('savedSearches')}</h2>
    {draft && <Editor key={mode} value={draft} facets={facets.data} local={local}
      onClose={() => navigate({ account: 'list' })} onSave={async value => {
        await accountRequest(`account/searches${chosen ? `/${chosen.id}` : ''}`, chosen ? 'PUT' : 'POST', value)
        await refresh()
        navigate({ account: 'list' })
      }} />}
    {searches.isPending && <p role="status">{t('loading')}</p>}
    {searches.isError && <p role="alert">{t('account_error')} <button className="text-button" onClick={() => void searches.refetch()}>{t('retry')}</button></p>}
    {searches.data && !saved.length && !draft && <p>{t('noSavedSearches')}</p>}
    {!!saved.length && <ul className="saved-searches">{saved.map(search => {
      const feed = searchParams(search, true)
      for (const key of ['lang', 'theme']) {
        const value = params.get(key)
        if (value) feed.set(key, value)
      }
      return <li key={search.id}>
        <div><h2>{search.name}</h2><p>{[search.q, t(search.delivery === 'digest' ? 'digestDelivery' : 'instantDelivery'),
          search.paused ? t('paused') : ''].filter(Boolean).join(' · ')}</p></div>
        <div className="account-actions">
          <a className="text-button" href={`/?${feed}`}>{t('viewMatches')}</a>
          <button className="text-button" onClick={() => navigate({ account: String(search.id) })}>{t('editSearch')}</button>
          <button className="text-button" disabled={busy} onClick={() => void change(async () => {
            await accountRequest(`account/searches/${search.id}`, 'PATCH', { paused: !search.paused })
            await refresh()
          })}>{t(search.paused ? 'resume' : 'pause')}</button>
          <button className="text-button" disabled={busy} onClick={() => {
            if (!window.confirm(t('deleteSearchConfirm', { name: search.name }))) return
            void change(async () => {
              await accountRequest(`account/searches/${search.id}`, 'DELETE')
            await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: preferenceKey })])
              if (search.id === chosen?.id) navigate({ account: 'list' })
            })
          }}>{t('deleteSearch')}</button>
        </div>
      </li>
    })}</ul>}
  </section>
}
