import { emailAddress, smtpMailer, type Mailer, type SmtpSocket } from './mail/smtp'

export interface ImageStore {
  get(itemId: number, position: number): Promise<Uint8Array | null>
  put(itemId: number, position: number, bytes: Uint8Array): Promise<void>
  has(itemId: number, position: number): Promise<boolean>
}

export interface Env {
  DB: D1Database
  ASSETS?: Pick<Fetcher, 'fetch'>
  IMAGES?: ImageStore
  PUBLIC_CACHE?: Pick<Cache, 'match' | 'put'>
  SMTP_CONNECT?: () => SmtpSocket
  LOCAL_SYNC?: string
  LOCAL_NO_SCRAPE?: string
  LOCAL_PORT?: string
  INVITED_EMAILS?: string
  PUBLIC_URL?: string
  CONTACT_EMAIL?: string
  TURNSTILE_SITE_KEY?: string
  TURNSTILE_SECRET_KEY?: string
  MAX_ACCOUNTS?: string
  PUBLIC_RATE_LIMIT?: RateLimit
  LOGIN_RATE_LIMIT?: RateLimit
  GMAIL_USER?: string
  GMAIL_APP_PASSWORD?: string
  TRADERA_APP_ID?: string
  TRADERA_APP_KEY?: string
}

export interface Account {
  id: number
  email: string
  language: 'sv' | 'en'
}

export const isLocal = (env: Env) => env.LOCAL_SYNC === '1'
export const isLoopback = (url: URL) => url.hostname === 'localhost' || url.hostname === '127.0.0.1'

export function publicOrigin(env: Env, requestUrl?: URL): string | null {
  if (isLocal(env)) {
    if (requestUrl) return isLoopback(requestUrl) ? requestUrl.origin : null
    const port = Number(env.LOCAL_PORT ?? 8787)
    return Number.isInteger(port) && port > 0 && port < 65536 ? `http://127.0.0.1:${port}` : null
  }
  try {
    const url = new URL(env.PUBLIC_URL ?? '')
    return url.protocol === 'https:' && url.pathname === '/' && !url.search && !url.hash &&
      !url.username && !url.password ? url.origin : null
  } catch {
    return null
  }
}

export function invited(env: Env, email: string): boolean {
  const entries = (env.INVITED_EMAILS ?? '').split(',').map(entry => entry.trim().toLowerCase()).filter(Boolean)
  return !entries.length || entries.includes(email.toLowerCase())
}

export const consoleMode = (env: Env) => isLocal(env) && !env.GMAIL_USER && !env.GMAIL_APP_PASSWORD

export function configuredMailer(env: Env): Mailer | null {
  if (consoleMode(env)) return {
    async send(mail) { console.info(`[local mail] ${mail.subject}\n${mail.body}`) },
  }
  const from = emailAddress(env.GMAIL_USER)
  const password = env.GMAIL_APP_PASSWORD?.replace(/ /g, '')
  if (!from || !password || /[\r\n\0]/.test(password)) return null
  if (env.SMTP_CONNECT) return smtpMailer(from, password, env.SMTP_CONNECT)
  return {
    async send(mail) {
      const { connect } = await import('cloudflare:sockets')
      await smtpMailer(from, password, () => connect({ hostname: 'smtp.gmail.com', port: 465 }, {
        secureTransport: 'on', allowHalfOpen: false,
      })).send(mail)
    },
  }
}
