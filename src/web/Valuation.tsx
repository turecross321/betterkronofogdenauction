import { useState } from 'react'
import type { FeedDetail, FeedItem } from '../shared/feed'
import { feePercentage, suggestedMaxBid, type MarketSource, type SourceName, type SourceValue } from '../shared/valuation'
import type { Locale, Message } from './i18n'

const sourceNames: Record<SourceName, Message> = {
  utrop: 'sourceUtrop', history: 'sourceHistory', auctionet: 'auctionet', tradera: 'tradera',
}
const basisNames: Record<MarketSource, Message> = { history: 'basisHistory', auctionet: 'auctionet', tradera: 'tradera' }
const certainty = { low: 'certaintyLow', medium: 'certaintyMedium', high: 'certaintyHigh' } as const satisfies Record<string, Message>

function currentPrice(item: FeedItem) {
  return item.bid !== null && item.bid > 0 ? item.bid : item.startPrice
}

const list = (names: string[], { t }: Locale) => names.length < 2 ? names.join('')
  : names.slice(0, -1).join(', ') + ' ' + t('and') + ' ' + names.at(-1)

// One compact line under the card price. Every card gets one so rows keep a steady rhythm.
export function CardValuation({ item, locale }: { item: FeedItem; locale: Locale }) {
  const { t, money, number } = locale
  const estimate = item.estimate
  if (item.status === 'ended') return <p className="card-estimate muted">{t('noValuationEnded')}</p>
  if (!estimate?.basis.length) return <p className="card-estimate muted">{t('noValuationShort')}</p>
  const price = currentPrice(item)
  const below = price !== null && price < estimate.value ? Math.round(100 * (1 - price / estimate.value)) : null
  const source = list(estimate.basis.map(name => t(basisNames[name])), locale)
  return <p className="card-estimate">
    <span>{t('valuedAt', { value: money(estimate.value) })}</span>
    <small>{item.discount !== undefined && below !== null
      ? t('percentBelowFrom', { percent: below < 1 ? '<' + number(1) : number(below), source })
      : t(certainty[estimate.confidence]) + ' · ' + source}</small>
  </p>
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
  return <div className="max-bid">
    <h4>{t('maxBidHelper')}</h4>
    <p>{t('maxBidHelp')}</p>
    {feeText && <p>{t('fees')}: {feeText}</p>}
    <div className="editor-fields">
      <label className="field"><span>{t('transportCost')}</span>
        <input inputMode="decimal" value={transport} onChange={event => setTransport(event.currentTarget.value)} placeholder="0" />
      </label>
      {percentage === null && <label className="field"><span>{t('feeAmount')}</span>
        <input inputMode="decimal" value={fee} onChange={event => setFee(event.currentTarget.value)} />
      </label>}
    </div>
    {result === null ? <p>{t(fixedFee === null && fee === '' ? 'enterFee' : 'invalidCosts')}</p>
      : <p className="max-bid-result"><output aria-live="polite">{t('suggestedMaxBid', { value: money(result) })}</output></p>}
  </div>
}

// The valuation box sits right under the price in the lot dialog and is always shown.
export function ValuationBox({ item, locale }: { item: FeedDetail; locale: Locale }) {
  const { t, money, number } = locale
  const estimate = item.estimate
  const market = item.status === 'active' && estimate && estimate.basis.length > 0 ? estimate : null
  let body
  if (item.status === 'ended') body = <p>{t('noValuationEndedLong')}</p>
  else if (!market) body = <>
    <p className="valuation-headline">{t('noValuation')}</p>
    <p>{t('noComparableSales')}</p>
    {item.startPrice !== null && item.startPrice > 0 && <p>{t('startPriceIsEstimate', { value: money(item.startPrice) })}</p>}
  </>
  else {
    const price = currentPrice(item)
    const below = price !== null && price < market.value ? Math.round(100 * (1 - price / market.value)) : null
    const sources = (Object.entries(market.sources) as [SourceName, SourceValue][])
    body = <>
      <p className="valuation-headline"><strong>{t('valuedAt', { value: money(market.value) })}</strong>
        <span className={'certainty ' + market.confidence}>{t(certainty[market.confidence])}</span></p>
      <p>{t('valuationBasedOn', { sources: list(market.basis.map(name => t(basisNames[name])), locale) })}
        {below !== null && below > 0 && <> {t('priceBelowValue', { percent: number(below) })}</>}
        {' '}{t('feesNotIncluded')}</p>
      <details className="valuation-more">
        <summary>{t('valuationDetails')}</summary>
        <ul className="valuation-sources">{sources.map(([name, source]) => <li key={name}>
          <strong>{t(sourceNames[name])} · {money(source.value)}</strong>
          <span>{t(source.matchNote)}{source.sampleSize === null ? '' : ' · ' + t('salesSample', { count: source.sampleSize })}</span>
          {source.low !== source.high && <span>{t('priceRange', { low: money(source.low), high: money(source.high) })}</span>}
        </li>)}</ul>
        {item.status === 'active' && <MaxBid estimate={market.value} feeText={item.fees} locale={locale} />}
      </details>
    </>
  }
  return <section className={market ? 'valuation-box' : 'valuation-box unvalued'} aria-labelledby="valuation-title">
    <h3 id="valuation-title">{t('valuationEstimate')}</h3>
    {body}
  </section>
}
