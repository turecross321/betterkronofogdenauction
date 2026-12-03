import { emailAddress, smtpMailer, type Mailer } from './mail/smtp'

export interface Env {
  DB: D1Database
  LOCAL_SYNC?: string
  LOCAL_NO_SCRAPE?: string
  LOCAL_PORT?: string
  INVITED_EMAILS?: string
  PUBLIC_URL?: string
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
  if (isLocal(env) && requestUrl && isLoopback(requestUrl)) return requestUrl.origin
  if (isLocal(env) && !requestUrl && !env.PUBLIC_URL) {
    const port = Number(env.LOCAL_PORT ?? 8787)
    if (Number.isInteger(port) && port > 0 && port < 65536) return `http://127.0.0.1:${port}`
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
  return entries.includes(email.toLowerCase()) || (!entries.length && isLocal(env))
}

export const consoleMode = (env: Env) => isLocal(env) && !env.GMAIL_USER && !env.GMAIL_APP_PASSWORD

export function configuredMailer(env: Env): Mailer | null {
  if (consoleMode(env)) return {
    async send(mail) { console.info(`[local mail] ${mail.subject}\n${mail.body}`) },
  }
  const from = emailAddress(env.GMAIL_USER)
  const password = env.GMAIL_APP_PASSWORD?.replace(/ /g, '')
  if (!from || !password || /[\r\n\0]/.test(password)) return null
  return {
    async send(mail) {
      const { connect } = await import('cloudflare:sockets')
      await smtpMailer(from, password, () => connect({ hostname: 'smtp.gmail.com', port: 465 }, {
        secureTransport: 'on', allowHalfOpen: false,
      })).send(mail)
    },
  }
}
