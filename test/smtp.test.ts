import { expect, it } from 'vitest'
import { encodeMail, smtpData, smtpMailer } from '../src/worker/mail/smtp'
import { decodedBody, fakeSmtp, smtpReplies } from './fakeSmtp'

const sender = 'send@example.test'
const mail = { to: 'invitee@example.test', subject: 'Nya träffar på Auktionsöversikten 🙌'.repeat(4), body: 'ÅÄÖ\n.en punkt\rTvå\r\nTre' }

it('speaks SMTP over a socket and encodes a Swedish message safely', async () => {
  const fake = fakeSmtp(smtpReplies)
  await smtpMailer(sender, 'fake-app-password', () => fake.socket).send(mail)
  expect(fake.writes.slice(0, 5)).toEqual([
    'EHLO localhost\r\n',
    `AUTH PLAIN ${btoa(`\0${sender}\0fake-app-password`)}\r\n`,
    `MAIL FROM:<${sender}>\r\n`, `RCPT TO:<${mail.to}>\r\n`, 'DATA\r\n',
  ])
  const data = fake.writes[5]
  expect(data.endsWith('\r\n.\r\n')).toBe(true)
  expect(data.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/)
  const encoded = [...data.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)]
  expect(encoded.every(word => word[0].length <= 75)).toBe(true)
  expect(encoded.map(word => Buffer.from(word[1], 'base64').toString('utf8')).join('')).toBe(mail.subject)
  expect(decodedBody(data)).toBe('ÅÄÖ\r\n.en punkt\r\nTvå\r\nTre')
  expect(fake.closed()).toBe(true)
  expect(smtpData('.start\n.\r\n..last\r')).toBe('..start\r\n..\r\n...last\r\n.\r\n')
})

it('rejects header injection, redacts SMTP replies and closes timed-out sockets', async () => {
  expect(() => encodeMail(sender, { ...mail, subject: 'safe\r\nBcc: other@example.test' })).toThrow('Invalid mail subject')
  expect(() => encodeMail(sender, { ...mail, to: 'test@example.test\nBcc: other@example.test' })).toThrow('Invalid mail address')
  const fake = fakeSmtp([smtpReplies[0], '535 echoed fake-app-password\r\n'])
  await expect(smtpMailer(sender, 'fake-app-password', () => fake.socket).send(mail)).rejects.toThrow(/^SMTP authentication failed \(535\)$/)
  expect(fake.closed()).toBe(true)
  const stalled = fakeSmtp()
  await expect(smtpMailer(sender, 'fake-app-password', () => stalled.socket, 10).send(mail)).rejects.toThrow('SMTP timed out')
  expect(stalled.closed()).toBe(true)
})

it('advertises only the HTTPS unsubscribe confirmation page in SMTP headers', () => {
  const url = 'https://auction.example.test/?view=unsubscribe#unsubscribe=abcdef'
  const encoded = encodeMail(sender, { ...mail, unsubscribeUrl: url })
  expect(encoded).toContain(`\r\nList-Unsubscribe: <${url}>\r\n`)
  expect(encoded).not.toContain('List-Unsubscribe-Post')
  expect(encodeMail(sender, { ...mail, unsubscribeUrl: 'http://127.0.0.1:8787/' })).not.toContain('List-Unsubscribe')
  expect(() => encodeMail(sender, { ...mail, unsubscribeUrl: url + '\r\nBcc: other@example.test' })).toThrow()
})
