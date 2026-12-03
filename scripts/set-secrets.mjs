// Run this yourself in your own terminal: it sends the production secrets straight to Cloudflare.
// Gmail and Tradera values come from .dev.vars; the Turnstile keys are asked for. Nothing is printed or saved.
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { parseArgs, parseEnv } from 'node:util'

const { values } = parseArgs({ options: {
  'env-file': { type: 'string', default: '.dev.vars' },
  'dry-run': { type: 'boolean', default: false },
} })

const local = parseEnv(await readFile(values['env-file'], 'utf8'))
const secrets = {}
for (const name of ['GMAIL_USER', 'GMAIL_APP_PASSWORD', 'CONTACT_EMAIL', 'TRADERA_APP_ID', 'TRADERA_APP_KEY']) {
  if (local[name]?.trim()) secrets[name] = local[name].trim()
}
for (const name of ['GMAIL_USER', 'GMAIL_APP_PASSWORD']) {
  if (!secrets[name]) throw new Error(`${name} is missing in ${values['env-file']}`)
}

// Echo is switched off while pasting, so keys do not stay on screen.
let muted = false
const output = new Writable({ write(chunk, _, done) { if (!muted) process.stdout.write(chunk); done() } })
const input = createInterface({ input: process.stdin, output, terminal: Boolean(process.stdin.isTTY) })
const lines = input[Symbol.asyncIterator]()
for (const [name, label] of [['TURNSTILE_SITE_KEY', 'Turnstile site key'], ['TURNSTILE_SECRET_KEY', 'Turnstile secret key']]) {
  process.stdout.write(`Paste the ${label} and press Enter (it stays hidden): `)
  muted = true
  const value = (await lines.next()).value?.trim()
  muted = false
  process.stdout.write('\n')
  if (!value) throw new Error(`No ${label} given; nothing was uploaded`)
  secrets[name] = value
}
input.close()
if (secrets.TURNSTILE_SITE_KEY === secrets.TURNSTILE_SECRET_KEY) throw new Error('The two Turnstile keys are identical; nothing was uploaded')

console.log('Uploading:', Object.keys(secrets).join(', '))
if (!values['dry-run']) {
  const child = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'secret', 'bulk'], { stdio: ['pipe', 'inherit', 'inherit'] })
  child.stdin.end(JSON.stringify(secrets))
  child.on('exit', code => { process.exitCode = code ?? 1 })
}
