import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Locale } from './i18n'
import { accountRequest, fetchJson, navigate } from './navigation'

export function Privacy({ local }: { local: Locale }) {
  const { t } = local
  const contact = useQuery({ queryKey: ['privacy-contact'],
    queryFn: ({ signal }) => fetchJson<{ email: string | null }>('/api/auth/contact', signal) })
  const address = contact.data?.email
  const [name, domain] = address?.split('@') ?? []
  return <section className="account-panel privacy-panel">
    <h1>{t('privacy')}</h1>
    <section>
      <h2>{t('privacyStorageHeading')}</h2>
      <p>{t('privacyAccount')}</p>
    </section>
    <section>
      <h2>{t('privacyRetentionHeading')}</h2>
      <p>{t('privacyRetention')}</p>
    </section>
    <section>
      <h2>{t('privacyServicesHeading')}</h2>
      <p>{t('privacyThirdParties')}</p>
    </section>
    <section>
      <h2>{t('privacyChoicesHeading')}</h2>
      <p>{t('privacyRights')}</p>
    </section>
    <section>
      <h2>{t('privacyContact')}</h2>
      <p>{address ? <a href={`mailto:${encodeURIComponent(name)}@${domain}`}>{address}</a>
        : t(contact.isPending ? 'loading' : 'contactUnavailable')}</p>
    </section>
    <button className="text-button" onClick={() => navigate({ view: null })}>{t('backToFeed')}</button>
  </section>
}

export function Unsubscribe({ token, local }: { token: string | null; local: Locale }) {
  const { t } = local
  const [state, setState] = useState<'ready' | 'busy' | 'done' | 'error'>('ready')
  return <section className="account-panel privacy-panel">
    <h1>{t('unsubscribe')}</h1>
    {state === 'done' ? <p role="status">{t('unsubscribeDone')}</p> : token ? <>
      <p>{t('unsubscribeHelp')}</p>
      <button className="action" disabled={state === 'busy'} onClick={async () => {
        setState('busy')
        try {
          await accountRequest('auth/unsubscribe', 'POST', { token })
          setState('done')
        } catch { setState('error') }
      }}>{t('unsubscribe')}</button>
      {state === 'error' && <p role="alert">{t('unsubscribeError')}</p>}
    </> : <p role="alert">{t('invalid_link')}</p>}
    <button className="text-button" onClick={() => navigate({ view: null })}>{t('backToFeed')}</button>
  </section>
}
