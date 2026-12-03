import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { warningTags, type FeedFacets } from '../shared/feed'
import { searchFromParams, searchParams, type SavedSearch, type SearchForm } from '../shared/savedSearch'
import type { DealPreferences } from '../shared/valuation'
import type { MailPreferences } from '../shared/planning'
import { FacetSelect } from './Feed'
import type { Language, Locale, Message } from './i18n'
import { accountRequest, fetchJson, navigate, updatedUrl, useParams } from './navigation'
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

const plainClick = (event: React.MouseEvent) => !(event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)

function FeedLink({ local, children }: { local: Locale; children?: ReactNode }) {
  const updates = { login: null, account: null, view: null }
  return <a className="text-button" href={updatedUrl(updates)} onClick={event => {
    if (!plainClick(event)) return
    event.preventDefault()
    navigate(updates)
  }}>{children ?? local.t('backToFeed')}</a>
}

export function Login({ token, onToken, onSignIn, language, local, siteKey, dark }: {
  token: string | null; onToken: (token: string | null) => void; onSignIn: () => Promise<void>;
  language: Language; local: Locale; siteKey: string | null; dark: boolean
}) {
  const { t } = local
  const params = useParams()
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const [link, setLink] = useState<string>()
  const [error, setError] = useState<Message>()
  const [challenge, setChallenge] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [wait, startWait] = useCooldown(60)
  const reason: Message | null = params.get('account') === 'new' ? 'signInToSaveSearch'
    : params.get('view') === 'favorites' ? 'signInToFavorites' : null
  const submit = async (event?: FormEvent) => {
    event?.preventDefault()
    setBusy(true)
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
  const errorBox = error && <p className="form-message error" role="alert">{t(error)}
    {!token && siteKey && error === 'challenge_failed' && !challenge && <> <button className="text-button" type="button" onClick={() => {
      setError(undefined)
      setAttempt(previous => previous + 1)
    }}>{t('retry')}</button></>}
  </p>
  const challengeBox = !token && siteKey && <Turnstile key={attempt} siteKey={siteKey} language={language} dark={dark}
    onToken={setChallenge} onError={() => setError('challenge_failed')} />

  if (token) return <section className="account-panel login-panel" aria-labelledby="login-title">
    <h1 id="login-title">{t('confirmSignIn')}</h1>
    <p>{t('confirmSignInHelp')}</p>
    <button className="action" type="button" disabled={busy} onClick={() => void submit()}>{t(busy ? 'signingIn' : 'signInNow')}</button>
    {errorBox}
    {error && <button className="button secondary" type="button" onClick={() => { onToken(null); setError(undefined) }}>{t('requestAnother')}</button>}
    <FeedLink local={local} />
  </section>

  if (sent) return <section className="account-panel login-panel" aria-labelledby="login-title">
    <h1 id="login-title">{t('checkYourMail')}</h1>
    <p className="form-message success" role="status">{t('linkRequested', { email })}</p>
    <p>{t('linkHelp')}</p>
    <p><strong>{t('spamHint')}</strong></p>
    {link && <a className="action" href={link} onClick={event => {
      event.preventDefault()
      onToken(new URLSearchParams(new URL(link).hash.slice(1)).get('login'))
      setLink(undefined)
      setSent(false)
    }}>{t('openLocalLink')}</a>}
    {challengeBox}
    <div className="button-row">
      <button className="button secondary" type="button" disabled={busy || wait > 0 || (Boolean(siteKey) && !challenge)}
        onClick={() => void submit()}>{busy ? t('sendingMail') : wait > 0 ? t('resendIn', { seconds: wait }) : t('resendLink')}</button>
      <button className="text-button" type="button" onClick={() => { setSent(false); setError(undefined) }}>{t('useOtherEmail')}</button>
    </div>
    {errorBox}
  </section>

  return <section className="account-panel login-panel" aria-labelledby="login-title">
    <h1 id="login-title">{t('signInTitle')}</h1>
    {reason && <p className="form-message info">{t(reason)}</p>}
    <p>{t('signInLead')}</p>
    <form className="account-form" onSubmit={submit}>
      <label className="field"><span>{t('emailAddress')}</span>
        <input type="email" name="email" autoComplete="email" required maxLength={254} value={email}
          onChange={event => setEmail(event.currentTarget.value)} />
      </label>
      {challengeBox}
      <button className="action" disabled={busy || wait > 0 || (Boolean(siteKey) && !challenge)}>
        {busy ? t('sendingMail') : wait > 0 ? t('resendIn', { seconds: wait }) : t('sendLink')}
      </button>
    </form>
    {errorBox}
    <div className="login-benefits">
      <h2>{t('accountBenefitsTitle')}</h2>
      <ul>
        <li>{t('benefitSearches')}</li>
        <li>{t('benefitFavorites')}</li>
        <li>{t('benefitDeals')}</li>
      </ul>
    </div>
    <p className="fine-print">{t('signUpConsent')}{' '}<a href={updatedUrl({ view: 'privacy', login: null, account: null })} onClick={event => {
      if (!plainClick(event)) return
      event.preventDefault()
      navigate({ view: 'privacy', login: null, account: null })
    }}>{t('privacyLink')}</a></p>
    <FeedLink local={local} />
  </section>
}

// Short, readable description of what a saved search looks for.
function describeSearch(search: SearchForm, local: Locale, facets?: FeedFacets) {
  const { t, money } = local
  const name = (list: FeedFacets['categories'] | undefined, id: string) => list?.find(option => option.id === id)?.name ?? id
  return [
    search.q && t('searchFor', { words: search.q }),
    search.exclude && t('searchWithout', { words: search.exclude }),
    search.maxPrice !== null && t('searchMaxPrice', { price: money(search.maxPrice) }),
    search.category && name(facets?.categories, search.category),
    search.county && name(facets?.counties, search.county),
    search.shipping && t('shippingOnly'),
    ...search.warning.map(tag => t(tag)),
  ].filter(Boolean).join(' · ') || t('searchEverything')
}

function SearchEditor({ value, facets, digestEnabled, onSave, onClose, local }: {
  value: SearchForm; facets?: FeedFacets; digestEnabled: boolean; onSave: (form: SearchForm) => Promise<void>
  onClose: () => void; local: Locale
}) {
  const { t } = local
  const existing = 'id' in value
  const [draft, setDraft] = useState(value)
  const [price, setPrice] = useState(value.maxPrice?.toString() ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Message>()
  const heading = useRef<HTMLHeadingElement>(null)
  const id = useId()
  useEffect(() => {
    heading.current?.scrollIntoView({ block: 'nearest' })
    heading.current?.focus()
  }, [])
  const update = <K extends keyof SearchForm>(key: K, next: SearchForm[K]) => setDraft(previous => ({ ...previous, [key]: next }))
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (price && !/^\d+$/.test(price)) { setError('invalid_search'); return }
    setBusy(true)
    setError(undefined)
    try { await onSave({ ...draft, name: draft.name.trim() || draft.q.trim() || t('searchUntitled'), maxPrice: price.length ? Number(price) : null }) }
    catch (failure) { setError(message(failure)) }
    finally { setBusy(false) }
  }
  return <form className="account-form search-editor" onSubmit={submit} aria-labelledby={id + 'title'}>
    <h3 id={id + 'title'} ref={heading} tabIndex={-1}>{t(existing ? 'editSearchTitle' : 'newSearchTitle')}</h3>
    {!existing && <p>{t('newSearchHelp')}</p>}
    <div className="editor-fields">
      <label className="field"><span>{t('searchName')}</span>
        <input value={draft.name} maxLength={80} placeholder={draft.q || t('searchNamePlaceholder')}
          onChange={event => update('name', event.currentTarget.value)} />
      </label>
      <label className="field"><span>{t('searchWords')}</span>
        <input value={draft.q} maxLength={200} placeholder={t('searchPlaceholder')}
          onChange={event => update('q', event.currentTarget.value)} />
      </label>
      <label className="field"><span>{t('maxPrice')}</span>
        <input value={price} inputMode="numeric" pattern="[0-9]*" maxLength={12}
          onChange={event => setPrice(event.currentTarget.value.trim())} />
      </label>
      <FacetSelect label={t('category')} options={facets?.categories ?? []} value={draft.category}
        fallback={t('anyCategory')} update={next => update('category', next)} />
      <FacetSelect label={t('county')} options={facets?.counties ?? []} value={draft.county}
        fallback={t('anyCounty')} update={next => update('county', next)} />
    </div>
    <details className="more-options" open={Boolean(draft.exclude || draft.shipping || draft.warning.length) || undefined}>
      <summary>{t('moreConditions')}</summary>
      <div className="more-options-body">
        <label className="field"><span>{t('excludedWords')}</span>
          <input value={draft.exclude} maxLength={200} placeholder={t('excludedWordsPlaceholder')}
            onChange={event => update('exclude', event.currentTarget.value)} />
        </label>
        <label className="check"><input type="checkbox" checked={draft.shipping}
          onChange={event => update('shipping', event.currentTarget.checked)} />{t('shippingOnly')}</label>
        <fieldset><legend>{t('warningsOnlyWith')}</legend><div className="checks">{warningTags.map(tag => <label key={tag} className="check">
          <input type="checkbox" checked={draft.warning.includes(tag)} onChange={event => update('warning', event.currentTarget.checked
            ? [...draft.warning, tag] : draft.warning.filter(value => value !== tag))} />{t(tag)}
        </label>)}</div></fieldset>
      </div>
    </details>
    <fieldset className="choice-group">
      <legend>{t('deliveryQuestion')}</legend>
      <label className="choice"><input type="radio" name={id + 'delivery'} checked={draft.delivery === 'instant'}
        onChange={() => update('delivery', 'instant')} />
        <span><strong>{t('instantDelivery')}</strong><small>{t('instantDeliveryHelp')}</small></span></label>
      <label className="choice"><input type="radio" name={id + 'delivery'} checked={draft.delivery === 'digest'}
        onChange={() => update('delivery', 'digest')} />
        <span><strong>{t('digestDelivery')}</strong><small>{t(digestEnabled ? 'digestDeliveryHelp' : 'digestWillTurnOn')}</small></span></label>
    </fieldset>
    {error && <p className="form-message error" role="alert">{t(error)}</p>}
    <div className="button-row">
      <button className="action" disabled={busy}>{t(busy ? 'saving' : existing ? 'saveChanges' : 'saveSearchButton')}</button>
      <button className="button secondary" type="button" onClick={onClose}>{t('cancel')}</button>
    </div>
  </form>
}

type Status = { key: Message; error: boolean } | undefined

function StatusText({ status, local }: { status: Status; local: Locale }) {
  // Kept mounted so screen readers announce changes.
  return <p className={'save-status' + (status?.error ? ' error' : '')} role={status?.error ? 'alert' : 'status'}>
    {status && <>{!status.error && <span aria-hidden="true">✓ </span>}{local.t(status.key)}</>}
  </p>
}

function SavedSearches({ email, local, facets, mail, onMailChange }: {
  email: string; local: Locale; facets?: FeedFacets; mail?: MailPreferences; onMailChange: (value: MailPreferences) => void
}) {
  const { t } = local
  const params = useParams()
  const mode = params.get('account')
  const queryClient = useQueryClient()
  const [status, setStatus] = useState<Status>()
  const [busy, setBusy] = useState(false)
  const searches = useQuery({
    queryKey: ['saved-searches', email],
    queryFn: ({ signal }) => fetchJson<SavedSearch[]>('/api/account/searches', signal),
  })
  const saved = searches.data ?? []
  const chosen = saved.find(search => String(search.id) === mode)
  const draft = mode === 'new' ? searchFromParams(params) : chosen
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['saved-searches', email] })
  const change = async (action: () => Promise<unknown>, success: Message) => {
    setStatus(undefined)
    setBusy(true)
    try {
      await action()
      setStatus({ key: success, error: false })
    } catch (error) {
      setStatus({ key: message(error), error: true })
    } finally { setBusy(false) }
  }
  const close = () => navigate({ account: 'list' }, true)
  const editor = draft && <SearchEditor key={mode} value={draft} facets={facets} local={local} digestEnabled={Boolean(mail?.digestEnabled)}
    onClose={close} onSave={async value => {
      await accountRequest(`account/searches${chosen ? `/${chosen.id}` : ''}`, chosen ? 'PUT' : 'POST', value)
      if (value.delivery === 'digest' && mail && !mail.digestEnabled) {
        onMailChange(await accountRequest<MailPreferences>('account/mail-preferences', 'PUT', { ...mail, digestEnabled: true }))
      }
      await refresh()
      setStatus({ key: chosen ? 'searchUpdated' : 'searchCreated', error: false })
      close()
    }} />
  return <section className="account-card" aria-labelledby="searches-title">
    <div className="card-heading">
      <div>
        <h2 id="searches-title">{t('savedSearches')}</h2>
        <p>{t('savedSearchesHelp')}</p>
      </div>
      {!draft && saved.length > 0 && saved.length < 12 && <button className="button secondary" type="button"
        onClick={() => navigate({ account: 'new' })}>{t('newSearchButton')}</button>}
    </div>
    <StatusText status={status} local={local} />
    {mode === 'new' && editor}
    {searches.isPending && <p role="status">{t('loading')}</p>}
    {searches.isError && <p className="form-message error" role="alert">{t('account_error')} <button className="text-button"
      onClick={() => void searches.refetch()}>{t('retry')}</button></p>}
    {searches.data && !saved.length && !draft && <div className="empty-state">
      <p><strong>{t('noSavedSearches')}</strong></p>
      <p>{t('noSavedSearchesHelp')}</p>
      <div className="button-row">
        <FeedLink local={local}>{t('goSearch')}</FeedLink>
        <button className="button secondary" type="button" onClick={() => navigate({ account: 'new' })}>{t('newSearchButton')}</button>
      </div>
    </div>}
    {!!saved.length && <ul className="saved-searches">{saved.map(search => {
      const feed = searchParams(search, true)
      for (const key of ['lang', 'theme']) {
        const value = params.get(key)
        if (value) feed.set(key, value)
      }
      if (search.id === chosen?.id) return <li key={search.id}>{editor}</li>
      return <li key={search.id} className={search.paused ? 'paused' : undefined}>
        <div className="search-summary">
          <h3>{search.name}</h3>
          <p>{describeSearch(search, local, facets)}</p>
          <p className="search-badges">
            <span className={'badge' + (search.paused ? ' muted' : '')}>{t(search.paused ? 'pausedBadge'
              : search.delivery === 'digest' ? 'digestBadge' : 'instantBadge')}</span>
            {!search.paused && search.delivery === 'digest' && mail && !mail.digestEnabled && <span className="badge warning">{t('digestOffBadge')}</span>}
          </p>
        </div>
        <div className="search-actions">
          <a className="button secondary" href={`/?${feed}`}>{t('viewMatches')}</a>
          <button className="button secondary" type="button" onClick={() => navigate({ account: String(search.id) })}>{t('editSearch')}</button>
          <button className="button secondary" type="button" disabled={busy} onClick={() => void change(async () => {
            await accountRequest(`account/searches/${search.id}`, 'PATCH', { paused: !search.paused })
            await refresh()
          }, search.paused ? 'searchResumed' : 'searchPaused')}>{t(search.paused ? 'resumeMail' : 'pauseMail')}</button>
          <button className="button danger-text" type="button" disabled={busy} onClick={() => {
            if (!window.confirm(t('deleteSearchConfirm', { name: search.name }))) return
            void change(async () => {
              await accountRequest(`account/searches/${search.id}`, 'DELETE')
              await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: ['deal-preferences', email] })])
            }, 'searchDeleted')
          }}>{t('deleteSearch')}</button>
        </div>
      </li>
    })}</ul>}
    {saved.length >= 12 && <p className="fine-print">{t('search_limit')}</p>}
  </section>
}

function Toggle({ checked, onChange, label, help, disabled }: {
  checked: boolean; onChange: (value: boolean) => void; label: string; help?: string; disabled?: boolean
}) {
  return <label className="toggle">
    <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={event => onChange(event.currentTarget.checked)} />
    <span><strong>{label}</strong>{help && <small>{help}</small>}</span>
  </label>
}

// Option lists keep stored values visible even when they were set to something unusual before.
const reminderMinutes = [15, 30, 60, 120, 180, 360, 720, 1440]
const dealWindows = [30, 60, 120, 180, 360, 720, 1440, 2880]
const dealDiscounts = [20, 30, 40, 50, 60, 70]

function durationLabel(minutes: number, { t }: Locale) {
  if (minutes % 1440 === 0) return t(minutes === 1440 ? 'oneDay' : 'daysCount', { count: minutes / 1440 })
  if (minutes % 60 === 0) return t(minutes === 60 ? 'oneHour' : 'hoursCount', { count: minutes / 60 })
  return t('minutesCount', { count: minutes })
}

function withCurrent(options: number[], current: number) {
  return options.includes(current) ? options : [...options, current].sort((a, b) => a - b)
}

function MailSettings({ mail, deals, searches, categories, local, onMail, onDeals }: {
  mail: MailPreferences; deals: DealPreferences; searches: SavedSearch[]; categories: FeedFacets['categories']; local: Locale
  onMail: (value: MailPreferences) => void; onDeals: (value: DealPreferences) => void
}) {
  const { t } = local
  const [status, setStatus] = useState<{ part: 'mail' | 'favorites' | 'digest' | 'deals'; value: Status }>()
  const [testWait, startTestWait] = useCooldown(30)
  const [testStatus, setTestStatus] = useState<Status>()
  const [testBusy, setTestBusy] = useState(false)
  const id = useId()
  const saveMail = async (part: 'mail' | 'favorites' | 'digest', next: MailPreferences) => {
    setStatus({ part, value: { key: 'saving', error: false } })
    try {
      onMail(await accountRequest<MailPreferences>('account/mail-preferences', 'PUT', next))
      setStatus({ part, value: { key: 'saved', error: false } })
    } catch (error) { setStatus({ part, value: { key: message(error), error: true } }) }
  }
  const saveDeals = async (next: DealPreferences) => {
    setStatus({ part: 'deals', value: { key: 'saving', error: false } })
    try {
      onDeals(await accountRequest<DealPreferences>('account/deal-alerts', 'PUT', next))
      setStatus({ part: 'deals', value: { key: 'saved', error: false } })
    } catch (error) { setStatus({ part: 'deals', value: { key: message(error), error: true } }) }
  }
  const statusFor = (part: NonNullable<typeof status>['part']) => <StatusText status={status?.part === part ? status.value : undefined} local={local} />
  const off = mail.mailOptOut
  const scope = deals.searchId !== null ? 's' + deals.searchId : deals.categoryId !== null ? 'c' + deals.categoryId : ''
  return <section className="account-card" aria-labelledby="mail-title">
    <div className="card-heading"><div>
      <h2 id="mail-title">{t('mailSettings')}</h2>
      <p>{t('mailSettingsHelp')}</p>
    </div></div>
    <div className={'setting' + (off ? ' highlight' : '')}>
      <Toggle checked={!off} label={t('allMailToggle')} help={t(off ? 'allMailOffHelp' : 'allMailOnHelp')}
        onChange={value => void saveMail('mail', { ...mail, mailOptOut: !value })} />
      {statusFor('mail')}
    </div>
    <fieldset className="setting-group" disabled={off} aria-describedby={off ? id + 'off' : undefined}>
      {off && <p id={id + 'off'} className="fine-print">{t('settingsKeptWhileOff')}</p>}
      <div className="setting">
        <h3>{t('favoriteReminders')}</h3>
        <label className="field inline-field"><span>{t('favoriteReminderWhen')}</span>
          <select value={mail.favoriteEndMinutes} onChange={event => void saveMail('favorites', { ...mail, favoriteEndMinutes: Number(event.currentTarget.value) })}>
            {withCurrent(reminderMinutes, mail.favoriteEndMinutes).map(minutes => <option key={minutes} value={minutes}>
              {t('beforeClosing', { time: durationLabel(minutes, local) })}</option>)}
          </select>
        </label>
        <p className="fine-print">{t('favoriteRemindersHelp')}</p>
        {statusFor('favorites')}
      </div>
      <div className="setting">
        <Toggle checked={mail.digestEnabled} label={t('digestToggle')} help={t('digestHelp')}
          onChange={value => void saveMail('digest', { ...mail, digestEnabled: value })} />
        {statusFor('digest')}
      </div>
      <div className="setting">
        <Toggle checked={deals.enabled} label={t('dealAlertsToggle')} help={t('dealAlertsHelp')}
          onChange={value => void saveDeals({ ...deals, enabled: value })} />
        {deals.enabled && <div className="setting-details">
          <label className="field"><span>{t('dealDiscountLabel')}</span>
            <select value={100 - deals.threshold} onChange={event => void saveDeals({ ...deals, threshold: 100 - Number(event.currentTarget.value) })}>
              {withCurrent(dealDiscounts, 100 - deals.threshold).map(percent => <option key={percent} value={percent}>
                {t('atLeastPercentBelow', { percent })}</option>)}
            </select>
          </label>
          <label className="field"><span>{t('dealWindowLabel')}</span>
            <select value={deals.windowMinutes} onChange={event => void saveDeals({ ...deals, windowMinutes: Number(event.currentTarget.value) })}>
              {withCurrent(dealWindows, deals.windowMinutes).map(minutes => <option key={minutes} value={minutes}>
                {t('withinTime', { time: durationLabel(minutes, local) })}</option>)}
            </select>
          </label>
          <label className="field"><span>{t('dealScopeLabel')}</span>
            <select value={scope} onChange={event => {
              const value = event.currentTarget.value
              void saveDeals({ ...deals, searchId: value.startsWith('s') ? Number(value.slice(1)) : null,
                categoryId: value.startsWith('c') ? value.slice(1) : null })
            }}>
              <option value="">{t('allLots')}</option>
              {searches.length > 0 && <optgroup label={t('savedSearches')}>
                {searches.map(search => <option key={search.id} value={'s' + search.id}>{search.name}</option>)}
              </optgroup>}
              <optgroup label={t('category')}>
                {deals.categoryId !== null && !categories.some(option => option.id === deals.categoryId) &&
                  <option value={'c' + deals.categoryId}>{deals.categoryId}</option>}
                {categories.map(option => <option key={option.id} value={'c' + option.id}>{option.name}</option>)}
              </optgroup>
            </select>
          </label>
        </div>}
        {statusFor('deals')}
      </div>
    </fieldset>
    <div className="setting test-mail">
      <div>
        <h3>{t('testMailTitle')}</h3>
        <p className="fine-print">{t('testMailHelp')}</p>
      </div>
      <button className="button secondary" type="button" disabled={off || testBusy || testWait > 0} onClick={async () => {
        setTestBusy(true)
        setTestStatus(undefined)
        try {
          await accountRequest('account/test-mail', 'POST')
          startTestWait()
          setTestStatus({ key: 'testMailSent', error: false })
        } catch (error) { setTestStatus({ key: message(error), error: true }) }
        finally { setTestBusy(false) }
      }}>{testWait > 0 ? t('resendIn', { seconds: testWait }) : t('sendTestMail')}</button>
      <StatusText status={testStatus} local={local} />
    </div>
  </section>
}

function AccountSettings({ email, local, onSignOut, onDelete }: {
  email: string; local: Locale; onSignOut: () => Promise<void>; onDelete: () => Promise<void>
}) {
  const { t } = local
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<Message>()
  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setError(undefined)
    try { await action() } catch (failure) { setError(message(failure)); setBusy(false) }
  }
  return <section className="account-card" aria-labelledby="account-settings-title">
    <div className="card-heading"><div>
      <h2 id="account-settings-title">{t('accountSettings')}</h2>
      <p>{t('signedInAs', { email })}</p>
    </div></div>
    <div className="button-row">
      <button className="button secondary" type="button" disabled={busy} onClick={() => void run(onSignOut)}>{t('signOut')}</button>
    </div>
    <details className="danger-zone" onToggle={event => { if (!event.currentTarget.open) setConfirming(false) }}>
      <summary>{t('deleteAccount')}</summary>
      <p>{t('deleteAccountHelp')}</p>
      {confirming ? <div className="button-row">
        <button className="button danger" type="button" disabled={busy} onClick={() => void run(onDelete)}>{t('deleteAccountConfirmButton')}</button>
        <button className="button secondary" type="button" disabled={busy} onClick={() => setConfirming(false)}>{t('cancel')}</button>
      </div> : <button className="button danger-outline" type="button" onClick={() => setConfirming(true)}>{t('deleteAccountStart')}</button>}
    </details>
    {error && <p className="form-message error" role="alert">{t(error)}</p>}
  </section>
}

export function AccountPanel({ email, local, onSignOut, onDelete }: {
  email: string; local: Locale; onSignOut: () => Promise<void>; onDelete: () => Promise<void>
}) {
  const { t } = local
  const queryClient = useQueryClient()
  const facets = useQuery({
    queryKey: ['facets', 'all'], staleTime: 120_000,
    queryFn: ({ signal }) => fetchJson<FeedFacets>('/api/facets?status=all', signal),
  })
  const searches = useQuery({
    queryKey: ['saved-searches', email],
    queryFn: ({ signal }) => fetchJson<SavedSearch[]>('/api/account/searches', signal),
  })
  const dealKey = ['deal-preferences', email]
  const deals = useQuery({
    queryKey: dealKey,
    queryFn: ({ signal }) => fetchJson<DealPreferences>('/api/account/deal-alerts', signal),
  })
  const mailKey = ['mail-preferences', email]
  const mail = useQuery({
    queryKey: mailKey,
    queryFn: ({ signal }) => fetchJson<MailPreferences>('/api/account/mail-preferences', signal),
  })
  const setMail = (value: MailPreferences) => queryClient.setQueryData(mailKey, value)
  return <section className="account-page" aria-labelledby="account-title">
    <div className="account-heading">
      <div>
        <h1 id="account-title">{t('account')}</h1>
        <p>{email}</p>
      </div>
      <FeedLink local={local} />
    </div>
    {mail.data?.mailOptOut && <p className="form-message warning">{t('allMailOffBanner')}</p>}
    <SavedSearches email={email} local={local} facets={facets.data} mail={mail.data} onMailChange={setMail} />
    {mail.data && deals.data ? <MailSettings mail={mail.data} deals={deals.data} searches={searches.data ?? []}
      categories={facets.data?.categories ?? []} local={local} onMail={setMail}
      onDeals={value => queryClient.setQueryData(dealKey, value)} />
      : mail.isError || deals.isError ? <section className="account-card"><p className="form-message error" role="alert">{t('account_error')}{' '}
        <button className="text-button" onClick={() => { void mail.refetch(); void deals.refetch() }}>{t('retry')}</button></p></section>
      : <section className="account-card"><p role="status">{t('loading')}</p></section>}
    <AccountSettings email={email} local={local} onSignOut={onSignOut} onDelete={onDelete} />
  </section>
}
