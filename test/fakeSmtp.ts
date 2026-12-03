import type { SmtpSocket } from '../src/worker/mail/smtp'

export function fakeSmtp(replies: string[] = []) {
  const writes: string[] = []
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let controller: ReadableStreamDefaultController<Uint8Array>
  let closed = false
  const feed = (text: string) => {
    const bytes = encoder.encode(text)
    controller.enqueue(bytes.slice(0, 3))
    controller.enqueue(bytes.slice(3))
  }
  const socket: SmtpSocket = {
    opened: Promise.resolve(),
    readable: new ReadableStream({
      start(value) { controller = value; feed('220 test ready\r\n') },
    }),
    writable: new WritableStream({
      write(bytes) {
        const reply = replies[writes.length]
        writes.push(decoder.decode(bytes))
        if (reply) feed(reply)
      },
    }),
    async close() { closed = true; controller.close() },
  }
  return { socket, writes, closed: () => closed }
}

export const smtpReplies = [
  '250-test.example.test\r\n250 AUTH PLAIN\r\n', '235 auth accepted\r\n', '250 ok\r\n',
  '250 ok\r\n', '354 send content\r\n', '250 accepted\r\n',
]

export function decodedBody(message: string) {
  return Buffer.from(message.split('\r\n\r\n')[1].split('\r\n.\r\n')[0].replaceAll('\r\n', ''), 'base64').toString('utf8')
}
