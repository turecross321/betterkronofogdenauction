import { once } from 'node:events'
import { Duplex } from 'node:stream'
import { connect } from 'node:tls'
import type { SmtpSocket } from '../worker/mail/smtp'

export function gmailSocket(): SmtpSocket {
  const host = 'smtp.gmail.com'
  const socket = connect({ host, servername: host, port: 465, rejectUnauthorized: true })
  const opened = once(socket, 'secureConnect')
  const streams = Duplex.toWeb(socket)
  return {
    opened,
    readable: streams.readable as ReadableStream<Uint8Array>,
    writable: streams.writable,
    async close() { socket.destroy() },
  }
}
