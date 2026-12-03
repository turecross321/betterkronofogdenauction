import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'
import { unstable_splitSqlQuery as splitSql } from 'wrangler'

const { values } = parseArgs({ options: {
  source: { type: 'string', default: '.backfill/live/sql' },
  out: { type: 'string' },
} })
const dailyTarget = 75_000
const ledger = 'CREATE TABLE IF NOT EXISTS cloud_backfill_imports (hash TEXT PRIMARY KEY NOT NULL);'
const list = async directory => (await readdir(directory)).filter(name => name.endsWith('.sql')).sort()
const root = resolve(values.source)
const files = await list(root)
if (!files.length) throw new Error('No backfill SQL exports found')

// Use the D1 engine’s row counters, which include ordinary index changes and FTS shadow-table work.
const runtime = new Miniflare(convertV4MiniflareOptions({
  script: 'export default {}', modules: true, port: 0,
  compatibilityDate: '2026-12-03', d1Databases: { DB: 'auction-backfill-audit', BASE: 'auction-backfill-base' },
}))
const chunks = []
let statements = 0
let reportedWrites = 0
let ordinaryWrites = 0
let ftsChanges = 0
let reads = 0
let largestStatement = 0
try {
  const db = await runtime.getD1Database('DB')
  const base = await runtime.getD1Database('BASE')
  const execute = (database, queries) => database.batch(queries.map(query => database.prepare(query)))
  for (const migration of await list('migrations')) {
    const queries = splitSql(await readFile(join('migrations', migration), 'utf8'))
    await execute(db, queries)
    await execute(base, queries)
  }
  await execute(base, ['DROP TRIGGER items_fts_insert', 'DROP TRIGGER items_fts_update',
    'DROP TRIGGER items_words_insert', 'DROP TRIGGER items_words_update'])
  const changes = database => database.prepare('SELECT total_changes() AS n').first('n')
  const count = (rows, key) => rows.reduce((sum, row) => sum + row.meta[key], 0)
  let fullChanges = await changes(db)
  let baseChanges = await changes(base)
  let chunk = { files: [], sql: [], written: 0 }
  for (const name of files) {
    const sql = await readFile(join(root, name), 'utf8')
    const queries = splitSql(sql)
    for (const query of queries) largestStatement = Math.max(largestStatement, Buffer.byteLength(query))
    const [results, baseline] = await Promise.all([execute(db, queries), execute(base, queries)])
    const [nextFull, nextBase] = await Promise.all([changes(db), changes(base)])
    const fts = (nextFull - fullChanges) - (nextBase - baseChanges)
    const reported = count(results, 'rows_written')
    const ordinary = count(baseline, 'rows_written')
    // The local D1 counter can omit FTS shadow-table writes. Add the FTS-only SQLite
    // changes to the rows counted with ordinary indexes, including work at commit.
    const written = Math.max(reported, ordinary + fts)
    fullChanges = nextFull
    baseChanges = nextBase
    reads += count(results, 'rows_read')
    reportedWrites += reported
    ordinaryWrites += ordinary
    ftsChanges += fts
    statements += queries.length
    if (written > dailyTarget - 10) throw new Error(`${name} exceeds one day's import allowance`)
    if (chunk.written + written > dailyTarget - 10) {
      chunks.push(chunk)
      chunk = { files: [], sql: [], written: 0 }
    }
    chunk.files.push(name)
    chunk.sql.push(sql)
    chunk.written += written
  }
  chunks.push(chunk)
  const counts = await db.prepare(`SELECT (SELECT COUNT(*) FROM auctions) AS auctions,
    (SELECT COUNT(*) FROM items) AS items, (SELECT COUNT(*) FROM thumbnails) AS thumbnails,
    (SELECT COUNT(*) FROM items_fts_docsize) AS trigram_docs,
    (SELECT COUNT(*) FROM items_words_docsize) AS word_docs`).first()
  const planningWrites = chunks.reduce((sum, entry) => sum + entry.written, 0)
  console.log(JSON.stringify({ exports: files.length, statements, largestStatement, reads, reportedWrites,
    ordinaryWrites, ftsChanges, planningWrites, ...counts }))
} finally {
  await runtime.dispose()
}

if (values.out) {
  // Creating a fresh destination prevents accidental reuse of a stale plan or replacement of exports.
  const output = resolve(values.out)
  await mkdir(output)
  const plan = []
  for (const [index, chunk] of chunks.entries()) {
    const payload = chunk.sql.join('\n')
    const hash = createHash('sha256').update(payload).digest('hex')
    const file = 'day-' + String(index + 1).padStart(2, '0') + '.sql'
    await writeFile(join(output, file), `${ledger}\n${payload}\nINSERT OR IGNORE INTO cloud_backfill_imports VALUES ('${hash}');\n`, { flag: 'wx' })
    plan.push({ file, hash, measuredRowsWritten: chunk.written, exports: chunk.files })
  }
  await writeFile(join(output, 'plan.json'), JSON.stringify(plan, null, 2) + '\n', { flag: 'wx' })
  console.log(`Prepared ${plan.length} daily import file(s) in ${output}`)
}
