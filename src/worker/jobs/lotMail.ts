import type { Account } from '../environment'

export async function notificationLease(db: D1Database, job: 'favorites' | 'digest', now: number, run: () => Promise<void>) {
  const token = crypto.randomUUID()
  const lease = await db.prepare('UPDATE notification_leases SET token = ?, until_at = ? WHERE job = ? AND until_at <= ? RETURNING job')
    .bind(token, now + 90_000, job, now).first()
  if (!lease) return
  try { await run() }
  finally {
    await db.prepare('UPDATE notification_leases SET token = NULL, until_at = 0 WHERE job = ? AND token = ?')
      .bind(job, token).run()
  }
}

export interface MailLot {
  id: number
  title: string
  price: number | null
  ends_at: number | null
}

export function lotMail(origin: string, language: Account['language']) {
  const sv = language === 'sv'
  const tag = sv ? 'sv-SE' : 'en-GB'
  const money = new Intl.NumberFormat(tag, { style: 'currency', currency: 'SEK', maximumFractionDigits: 2, minimumFractionDigits: 0 })
  const time = new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Stockholm' })
  const link = (id: number) => {
    const url = new URL(origin)
    url.searchParams.set('item', String(id))
    if (!sv) url.searchParams.set('lang', language)
    return url.href
  }
  const lines = (item: MailLot, details: string[]) => [
    item.title, ...details,
    item.price === null ? null : money.format(item.price),
    item.ends_at === null ? null : (sv ? 'Slutar ' : 'Ends ') + time.format(item.ends_at),
    link(item.id),
  ].filter(line => line !== null).join('\n')
  return { sv, money: money.format, lines }
}
