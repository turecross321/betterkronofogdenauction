import type { Account } from '../environment'
import type { Mail, Mailer } from './smtp'

export const secretFormat = /^[0-9a-f]{64}$/
export const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
export const secretToken = () => hex(crypto.getRandomValues(new Uint8Array(32)))

export async function sendAccountMail(db: D1Database, user: number, origin: string, mailer: Mailer,
  mail: Mail, language: Account['language']) {
  const account = await db.prepare('SELECT email, unsubscribe_key FROM users WHERE id = ? AND mail_opt_out = 0')
    .bind(user).first<{ email: string; unsubscribe_key: string | null }>()
  if (account?.email !== mail.to) return false
  const key = account.unsubscribe_key ?? await db.prepare(`
    UPDATE users SET unsubscribe_key = COALESCE(unsubscribe_key, ?)
    WHERE id = ? AND email = ? AND mail_opt_out = 0 RETURNING unsubscribe_key
  `).bind(secretToken(), user, mail.to).first<string>('unsubscribe_key')
  if (!key) return false
  const link = new URL(origin)
  link.searchParams.set('view', 'unsubscribe')
  if (language === 'en') link.searchParams.set('lang', language)
  link.hash = `unsubscribe=${key}`
  const label = language === 'sv' ? 'Avsluta aviseringsmejl' : 'Unsubscribe from notification emails'
  // RFC 2369 points to a confirmation page. No RFC 8058 POST header is advertised.
  await mailer.send({ ...mail, body: `${mail.body}\n\n${label}\n${link}`, unsubscribeUrl: link.href })
  return true
}
