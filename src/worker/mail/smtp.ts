export interface Mail {
  to: string
  subject: string
  body: string
  unsubscribeUrl?: string
}

export interface Mailer {
  send(mail: Mail): Promise<void>
}

export interface SmtpSocket {
  opened: Promise<unknown>
  readable: ReadableStream<Uint8Array>
  writable: WritableStream<Uint8Array>
  close(): Promise<void>
}

const utf8 = new TextEncoder()
class SmtpError extends Error {}

export function base64(bytes: Uint8Array) {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export function emailAddress(value: unknown): string | null {
  if (typeof value !== 'string' || /[\r\n]/.test(value)) return null
  const address = value.trim().toLowerCase()
  return address.length <= 254 &&
    /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(address) &&
    address.indexOf('@') <= 64 ? address : null
}

function subjectHeader(subject: string) {
  if (/[\u0000-\u001f\u007f]/.test(subject) || subject.length > 200) throw new Error('Invalid mail subject')
  const words: string[] = []
  let bytes: number[] = []
  for (const char of subject) {
    const encoded = utf8.encode(char)
    if (bytes.length + encoded.length > 42) {
      words.push(base64(Uint8Array.from(bytes)))
      bytes = []
    }
    bytes.push(...encoded)
  }
  if (bytes.length) words.push(base64(Uint8Array.from(bytes)))
  return words.map(word => `=?UTF-8?B?${word}?=`).join('\r\n ')
}

const crlf = (text: string) => text.replace(/\r\n|\r|\n/g, '\r\n')
export const smtpData = (text: string) => crlf(text).replace(/(^|\r\n)\./g, '$1..').replace(/(?:\r\n)?$/, '\r\n.\r\n')

export function encodeMail(from: string, mail: Mail) {
  if (!emailAddress(from) || !emailAddress(mail.to) || from !== emailAddress(from) || mail.to !== emailAddress(mail.to)) {
    throw new Error('Invalid mail address')
  }
  const body = base64(utf8.encode(crlf(mail.body))).match(/.{1,76}/g)?.join('\r\n') ?? ''
  const unsubscribe = mail.unsubscribeUrl && new URL(mail.unsubscribeUrl)
  if (unsubscribe && (unsubscribe.protocol !== 'https:' || /[\s<>]/.test(mail.unsubscribeUrl!))) {
    // Local console links use HTTP. Do not advertise those as mail-client unsubscribe URLs.
    if (unsubscribe.hostname !== 'localhost' && unsubscribe.hostname !== '127.0.0.1') throw new Error('Invalid unsubscribe URL')
  }
  return [
    `From: <${from}>`, `To: <${mail.to}>`, `Subject: ${subjectHeader(mail.subject)}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${crypto.randomUUID()}@${from.split('@')[1]}>`,
    ...(unsubscribe && unsubscribe.protocol === 'https:' && !/[\s<>]/.test(mail.unsubscribeUrl!)
      ? [`List-Unsubscribe: <${unsubscribe.href}>`] : []),
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', body,
  ].join('\r\n')
}

async function exchange(socket: SmtpSocket, from: string, password: string, mail: Mail, data: string) {
  const reader = socket.readable.getReader()
  const writer = socket.writable.getWriter()
  const decoder = new TextDecoder()
  let buffer = ''
  const reply = async (step: string, ...codes: number[]) => {
    for (let lines = 0; lines < 64; lines++) {
      while (!buffer.includes('\r\n')) {
        const { done, value } = await reader.read()
        if (done || buffer.length > 4096) throw new SmtpError(`SMTP ${step} reply incomplete`)
        buffer += decoder.decode(value, { stream: true })
      }
      const end = buffer.indexOf('\r\n')
      const line = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      const match = /^(\d{3})([- ]|$)/.exec(line)
      const code = Number(match?.[1])
      // Servers can echo credentials or message contents. Report only the step and numeric code.
      if (!codes.includes(code) || end > 4096) throw new SmtpError(`SMTP ${step} failed (${code || 'invalid reply'})`)
      if (match?.[2] !== '-') return
    }
    throw new SmtpError(`SMTP ${step} reply too long`)
  }
  const command = async (line: string, step: string, ...codes: number[]) => {
    await writer.write(utf8.encode(`${line}\r\n`))
    await reply(step, ...codes)
  }
  try {
    await socket.opened
    await reply('greeting', 220)
    await command('EHLO localhost', 'EHLO', 250)
    await command(`AUTH PLAIN ${base64(utf8.encode(`\0${from}\0${password}`))}`, 'authentication', 235)
    await command(`MAIL FROM:<${from}>`, 'sender', 250)
    await command(`RCPT TO:<${mail.to}>`, 'recipient', 250, 251)
    await command('DATA', 'DATA', 354)
    await writer.write(utf8.encode(data))
    await reply('delivery', 250)
  } finally {
    reader.releaseLock()
    writer.releaseLock()
  }
}

export function smtpMailer(from: string, password: string, connect: () => SmtpSocket, timeoutMs = 8_000): Mailer {
  return {
    async send(mail) {
      const data = smtpData(encodeMail(from, mail))
      let socket: SmtpSocket | undefined
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        socket = connect()
        const deadline = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new SmtpError('SMTP timed out')), timeoutMs)
        })
        await Promise.race([exchange(socket, from, password, mail, data), deadline])
      } catch (error) {
        // Discard transport errors, which may contain the data passed to the socket.
        throw error instanceof SmtpError ? error : new Error('SMTP connection failed')
      } finally {
        clearTimeout(timer)
        void socket?.close().catch(() => {})
      }
    },
  }
}
