import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { Bid } from '../shared/types'
import type { Locale } from './i18n'

const height = 200
const top = 24
const bottom = 24

// A round step that gives at most four gridlines above zero.
function gridStep(max: number) {
  const rough = max / 4
  const power = 10 ** Math.floor(Math.log10(rough))
  return [1, 2, 2.5, 5, 10].find(factor => factor * power >= rough)! * power
}

// The price is held until the next bid, so it is drawn as steps rather than slopes.
export function PriceChart({ bids, endedAt, active: running, locale }: {
  bids: Bid[]; endedAt: number | null; active: boolean; locale: Locale
}) {
  const { t, money, number, date, timestamp } = locale
  const frame = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [active, setActive] = useState<number | null>(null)
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(frame.current!)
    return () => observer.disconnect()
  }, [])

  const first = bids[0].at
  const last = bids[bids.length - 1]
  // A running auction's line reaches the present.
  const end = Math.max(endedAt ?? (running ? Date.now() : last.at), last.at)
  const axis = date(first) === date(end) ? timestamp : date
  const step = gridStep(last.amount)
  const ceiling = Math.ceil(last.amount / step) * step
  const ticks = Array.from({ length: Math.round(ceiling / step) + 1 }, (_, i) => i * step)
  const short = (value: number) => value >= 1000 ? number(value / 1000) + 'k' : number(value)
  const left = 40
  const right = 8
  const x = (at: number) => left + (end === first ? 1 : (at - first) / (end - first)) * Math.max(0, width - left - right)
  const y = (amount: number) => top + (1 - amount / ceiling) * (height - top - bottom)
  const path = `M${x(first)},${y(bids[0].amount)}` + bids.slice(1).map(bid => `H${x(bid.at)}V${y(bid.amount)}`).join('') + `H${x(end)}`
  const shown = active === null ? null : bids[active]

  const point = (event: PointerEvent<SVGSVGElement>) => {
    const position = event.clientX - event.currentTarget.getBoundingClientRect().left
    let index = 0
    while (index < bids.length - 1 && x(bids[index + 1].at) <= position) index++
    setActive(index)
  }
  const keys = (event: KeyboardEvent) => {
    const move = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
    if (!move) return
    event.preventDefault()
    setActive(Math.min(bids.length - 1, Math.max(0, (active ?? bids.length - 1) + move)))
  }

  return <section className="price-history">
    <h3>{t('priceHistory')}</h3>
    <div className="price-chart" ref={frame}>
      {width > 0 && <svg width={width} height={height} tabIndex={0} role="img"
        aria-label={`${t('priceHistory')}: ${money(bids[0].amount)} – ${money(last.amount)}`}
        onPointerMove={point} onPointerDown={point} onPointerLeave={() => setActive(null)}
        onFocus={() => setActive(bids.length - 1)} onBlur={() => setActive(null)} onKeyDown={keys}>
        {ticks.map(value => <g key={value}>
          <line className="grid" x1={left} x2={width - right} y1={y(value)} y2={y(value)} />
          <text x={left - 6} y={y(value) + 4} textAnchor="end">{short(value)}</text>
        </g>)}
        <text x={left} y={height - 6}>{axis(first)}</text>
        <text x={width - right} y={height - 6} textAnchor="end">{axis(end)}</text>
        <path className="line" d={path} />
        {shown && <line className="crosshair" x1={x(shown.at)} x2={x(shown.at)} y1={top} y2={height - bottom} />}
        <circle cx={x(shown?.at ?? end)} cy={y(shown?.amount ?? last.amount)} r={4.5} />
        {!shown && <text className="end-value" x={width - right} y={y(last.amount) - 9} textAnchor="end">{money(last.amount)}</text>}
      </svg>}
      {shown && <div className="chart-tooltip" role="status"
        style={x(shown.at) < width / 2 ? { left: x(shown.at) + 8 } : { right: width - x(shown.at) + 8 }}>
        <strong>{money(shown.amount)}</strong><span>{timestamp(shown.at)}</span>
      </div>}
    </div>
    <details>
      <summary>{t('priceHistoryTable')}</summary>
      <table>
        <thead><tr><th scope="col">{t('priceHistoryTime')}</th><th scope="col">{t('priceHistoryAmount')}</th></tr></thead>
        <tbody>{bids.map(bid => <tr key={bid.amount}><td>{timestamp(bid.at)}</td><td>{money(bid.amount)}</td></tr>)}</tbody>
      </table>
    </details>
  </section>
}
