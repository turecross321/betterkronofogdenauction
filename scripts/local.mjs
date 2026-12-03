import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rmdir, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { extractDescriptionMetadata } from '../src/shared/description.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const wrangler = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js')
const vite = join(root, 'node_modules', 'vite', 'bin', 'vite.js')
const interval = 60_000
// While item pages are still waiting to be fetched, tick faster (each tick is about three paced requests).
const catchUpInterval = 10_000
const stop = new AbortController()
let child

function killChild() {
  const running = child
  if (!running?.pid || running.exitCode !== null || running.signalCode !== null) return
  if (process.platform === 'win32') {
    const kill = spawn('taskkill.exe', ['/pid', String(running.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true })
    kill.on('error', () => running.kill())
    kill.on('exit', code => { if (code !== 0) running.kill() })
  } else {
    try { process.kill(-running.pid, 'SIGTERM') } catch (error) { if (error.code !== 'ESRCH') throw error }
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  stop.abort()
  killChild()
})

function run(entry, args, { env, capture = false } = {}) {
  stop.signal.throwIfAborted()
  return new Promise((resolveRun, rejectRun) => {
    const processChild = spawn(process.execPath, [entry, ...args], {
      cwd: root, env, windowsHide: true, detached: process.platform !== 'win32',
      stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit'],
    })
    child = processChild
    let output = ''
    processChild.stdout?.setEncoding('utf8').on('data', chunk => { output += chunk })
    processChild.on('error', rejectRun)
    processChild.on('close', (code, signal) => {
      if (child === processChild) child = undefined
      if (code === 0 || stop.signal.aborted) resolveRun(output)
      else rejectRun(new Error(`${args.slice(0, 3).join(' ')} exited with ${signal ?? code}`))
    })
  })
}

async function importBackfill(d1) {
  const directory = join(root, '.backfill', 'live', 'sql')
  const entries = await readdir(directory, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const files = entries.filter(entry => entry.isFile() && entry.name.endsWith('.sql')).map(entry => entry.name).sort()
  if (!files.length) return

  const ledger = 'CREATE TABLE IF NOT EXISTS local_backfill_imports (hash TEXT PRIMARY KEY NOT NULL)'
  const output = await d1(['--command', `${ledger}; SELECT hash FROM local_backfill_imports;`], true)
  stop.signal.throwIfAborted()
  const imported = new Set(JSON.parse(output).flatMap(result => result.results.map(row => row.hash)))
  const temp = await mkdtemp(join(tmpdir(), 'auction-backfill-'))
  const staged = join(temp, 'import.sql')
  try {
    for (const name of files) {
      stop.signal.throwIfAborted()
      const source = await readFile(join(directory, name))
      const hash = createHash('sha256').update(source).digest('hex')
      if (imported.has(hash)) continue
      // Wrangler executes a local file as one D1 batch, including the ledger write.
      await writeFile(staged, `${source.toString('utf8')}\nINSERT OR IGNORE INTO local_backfill_imports (hash) VALUES ('${hash}');\n`)
      console.log(`Importing ${name}`)
      await d1(['--file', staged], true)
      imported.add(hash)
    }
  } finally {
    await unlink(staged).catch(error => { if (error.code !== 'ENOENT') throw error })
    await rmdir(temp)
  }
}

async function repairRegistrationNumbers(d1) {
  const mark = 'registration-numbers-v1'
  const sql = 'CREATE TABLE IF NOT EXISTS local_repairs (name TEXT PRIMARY KEY NOT NULL)'
  const [, repairs] = JSON.parse(await d1(['--command', `${sql}; SELECT name FROM local_repairs WHERE name = '${mark}';`], true))
  if (repairs.results.length) return

  const [items] = JSON.parse(await d1(['--command', 'SELECT id, description FROM items WHERE regnr IS NULL AND description IS NOT NULL'], true))
  const updates = items.results.flatMap(({ id, description }) => {
    const { regnr } = extractDescriptionMetadata(description)
    return regnr ? [`UPDATE items SET regnr = '${regnr}' WHERE id = ${id} AND regnr IS NULL;`] : []
  })
  for (let i = 0; i < updates.length; i += 50) {
    await d1(['--command', updates.slice(i, i + 50).join('\n')], true)
  }
  await d1(['--command', `INSERT OR IGNORE INTO local_repairs VALUES ('${mark}')`], true)
  if (updates.length) console.log(`Recovered ${updates.length} missing registration numbers`)
}

async function checkPort(port) {
  const probe = createServer()
  await new Promise((resolveProbe, rejectProbe) => {
    probe.once('error', rejectProbe)
    probe.listen(port, '127.0.0.1', () => probe.close(resolveProbe))
  })
}

async function schedule(origin, signal) {
  const readyBy = Date.now() + 30_000
  for (;;) {
    const response = await fetch(`${origin}/api/status`, { signal: AbortSignal.any([signal, AbortSignal.timeout(1000)]) }).catch(() => null)
    if (response?.ok && response.headers.get('content-type')?.includes('application/json')) {
      await response.body?.cancel()
      break
    }
    if (Date.now() >= readyBy) throw new Error('Timed out waiting for the local Worker')
    await delay(350, undefined, { signal })
  }

  for (;;) {
    const started = Date.now()
    try {
      const response = await fetch(`${origin}/cdn-cgi/handler/scheduled`, { method: 'POST', headers: { Origin: origin }, redirect: 'error', signal })
      await response.body?.cancel()
      if (!response.ok || response.headers.get('content-type')?.includes('text/html')) {
        throw new Error(`unexpected response (HTTP ${response.status})`)
      }
    } catch (error) {
      if (signal.aborted) return
      console.error(`Scheduled update failed: ${error.message}`)
    }
    const status = await fetch(`${origin}/api/status`, { signal }).then(response => response.json()).catch(() => null)
    const wait = status?.queuedDetails > 0 ? catchUpInterval : interval
    await delay(Math.max(0, wait - (Date.now() - started)), undefined, { signal })
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    'persist-to': { type: 'string', default: '.wrangler/state' },
    port: { type: 'string', default: '8787' },
    'no-sync': { type: 'boolean', default: false },
  } })
  const port = Number(values.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid local port')
  await checkPort(port)
  const persist = resolve(root, values['persist-to'])
  await mkdir(persist, { recursive: true })
  const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG_PATH: join(persist, 'wrangler.log') }
  const local = ['--local', '--persist-to', persist]
  await run(wrangler, ['d1', 'migrations', 'apply', 'DB', ...local], { env })
  const d1 = (args, capture) => run(wrangler, ['d1', 'execute', 'DB', ...local, ...args, ...(capture ? ['--json'] : [])], { env, capture })
  await importBackfill(d1)
  await repairRegistrationNumbers(d1)
  await run(vite, ['build'])

  const server = run(wrangler, ['dev', ...local, '--ip', '127.0.0.1', '--port', String(port),
    // Without this, Wrangler presents local requests as coming from the production route's hostname.
    '--local-upstream', `127.0.0.1:${port}`,
    '--test-scheduled', '--show-interactive-dev-session=false', '--var', 'LOCAL_SYNC:1',
    '--var', `PUBLIC_URL:http://127.0.0.1:${port}`,
    '--var', `LOCAL_PORT:${port}`, '--var', `LOCAL_NO_SCRAPE:${values['no-sync'] ? '1' : '0'}`], { env })
  try {
    if (values['no-sync']) await server
    else await Promise.race([server, schedule(`http://127.0.0.1:${port}`, stop.signal)])
  } finally {
    stop.abort()
    killChild()
  }
}

main().catch(error => {
  if (error.name === 'AbortError') return
  console.error(error.message)
  process.exitCode = 1
})
