import { useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { FeedDetail } from '../shared/feed'
import { feePercentage, suggestedMaxBid, type EstimateSummary, type SourceName, type SourceValue } from '../shared/valuation'
import { accountRequest } from './navigation'
import type { Locale, Message } from './i18n'

const sourceNames: Record<SourceName, Message> = {
  utrop: 'sourceUtrop', history: 'sourceHistory', auctionet: 'auctionet', tradera: 'tradera', manual: 'manualValue',
}

export function CardEstimate({ estimate, discount, locale }: {
  estimate?: EstimateSummary | null; discount?: number; locale: Locale
}) {
  const { t, money, number } = locale
  // In the plain feed a weak estimate mostly repeats the start price, so only show it where it adds something.
  if (discount === undefined && (!estimate || estimate.confidence === 'low')) return null
  if (!estimate) return <p className="card-estimate">{t('insufficientValuation')}</p>
  return <div className="card-estimate">
    <span>{t('shortEstimate', { value: money(estimate.value) })}</span>
    <small>{t(estimate.confidence)}{discount === undefined ? '' : ' · ' + t('belowEstimate', {
      percent: discount < 10 ? '<' + number(0.1) : number(discount / 100),
    })}</small>
  </div>
}

function ManualEditor({ id, price, locale }: { id: number; price: number | null; locale: Locale }) {
  const { t } = locale
  const query = useQueryClient()
  const [value, setValue] = useState(price?.toString() ?? '')
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Message>()
  async function save(next: number | null) {
    setBusy(true)
    setFeedback(undefined)
    try {
      await accountRequest(`account/items/${id}/manual-value`, next === null ? 'DELETE' : 'PUT',
        next === null ? undefined : { value: next })
      if (next === null) setValue('')
      setFeedback('saved')
      await Promise.all(['item', 'lots'].map(key => query.invalidateQueries({ queryKey: [key] })))
    } catch { setFeedback('account_error') }
    finally { setBusy(false) }
  }
  const submit = (event: FormEvent) => { event.preventDefault(); void save(Number(value)) }
  return <form className="account-form valuation-form" onSubmit={submit}>
    <label className="field">{t('manualValueSek')}
      <input type="number" inputMode="numeric" min="1" max={Number.MAX_SAFE_INTEGER} step="1" required value={value}
        onChange={event => setValue(event.currentTarget.value)} />
    </label>
    <div className="account-actions">
      <button className="action" disabled={busy}>{t('save')}</button>
      {price !== null && <button className="text-button" type="button" disabled={busy} onClick={() => void save(null)}>{t('removeManual')}</button>}
    </div>
    {feedback && <span role={feedback === 'saved' ? 'status' : 'alert'}>{t(feedback)}</span>}
  </form>
}

function MaxBid({ estimate, feeText, locale }: { estimate: number; feeText: string | null; locale: Locale }) {
  const { t, money } = locale
  const [transport, setTransport] = useState('')
  const [fee, setFee] = useState('')
  const percentage = feePercentage(feeText)
  const parseCost = (value: string) => /^\d{1,9}(?:[.,]\d{1,2})?$/.test(value) ? Number(value.replace(',', '.')) : null
  const travel = parseCost(transport || '0')
  const fixedFee = percentage === null ? parseCost(fee) : 0
  const result = travel === null || fixedFee === null ? null : suggestedMaxBid(estimate, travel, fixedFee, percentage)
  return <section>
    <h3>{t('maxBidHelper')}</h3>
    {feeText && <p>{feeText}</p>}
    <div className="editor-fields">
      <label className="field">{t('transportCost')}
        <input inputMode="decimal" value={transport} onChange={event => setTransport(event.currentTarget.value)} placeholder="0" />
      </label>
      {percentage === null && <label className="field">{t('feeAmount')}
        <input inputMode="decimal" value={fee} onChange={event => setFee(event.currentTarget.value)} />
      </label>}
    </div>
    {result === null ? <p>{t(fixedFee === null && fee === '' ? 'enterFee' : 'invalidCosts')}</p>
      : <p className="max-bid-result"><output aria-live="polite">{t('suggestedMaxBid', { value: money(result) })}</output></p>}
  </section>
}

export function DetailValuation({ item, locale, signedIn }: { item: FeedDetail; locale: Locale; signedIn: boolean }) {
  const { t, money } = locale
  const estimate = item.estimate
  return <>
    <section>
      <h3>{t('valuationEstimate')}</h3>
      {estimate ? <>
        <p className="valuation-total"><strong>{money(estimate.value)}</strong> <span>{t(estimate.confidence)}</span></p>
        <ul className="valuation-sources">{(Object.entries(estimate.sources) as [SourceName, SourceValue][]).map(([name, source]) =>
          <li key={name}>
            <strong>{t(sourceNames[name])} · {money(source.value)}</strong>
            <span>{t(source.matchNote)}{source.sampleSize === null ? '' : ' · ' + t('salesSample', { count: source.sampleSize })}</span>
            {source.low !== source.high && <span>{money(source.low)}–{money(source.high)}</span>}
          </li>)}</ul>
        {estimate.sources.utrop && Object.keys(estimate.sources).length === 1 && <p>{t('noComparableSales')}</p>}
      </> : <p>{t('insufficientValuation')}</p>}
      {signedIn && <ManualEditor key={item.id} id={item.id} price={item.manualValue ?? null} locale={locale} />}
    </section>
    {estimate && <MaxBid estimate={estimate.value} feeText={item.fees} locale={locale} />}
  </>
}
