import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { transaction } from '../src/server/database.ts'
import { migrate } from '../src/server/migrations.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const input = resolve(root, process.argv[2] ?? '.wrangler/state/v3/d1')
const output = resolve(root, 'data/seed/auction.sqlite')
// From migrations 0001, 0002 and 0006–0009, plus local import bookkeeping.
const privateTables = new Set([
  'users', 'login_tokens', 'saved_searches', 'favorites', 'hidden_items', 'sent_notifications',
  'alert_prefs', 'push_subscriptions', 'place_watches', 'sessions', 'login_limits', 'mail_budgets',
  'mail_daily', 'alert_outbox', 'deal_outbox', 'favorite_outbox', 'local_backfill_imports', 'local_repairs',
])
const publicTables = new Set([
  'd1_migrations', 'sqlite_sequence', 'auctions', 'counties', 'locations', 'categories',
  'items', 'item_images', 'jobs', 'sync_state', 'results', 'thumbnails', 'valuations', 'alert_items',
  'valuation_jobs', 'item_estimates', 'valuation_providers', 'auctionet_cache', 'tradera_requests',
  'pickup_places', 'geocode_state', 'alert_state', 'saved_search_ids', 'deal_alert_state', 'notification_leases',
  'thumbnail_misses', 'bid_history',
  ...['items_fts', 'items_words'].flatMap(table => [table, ...['data', 'idx', 'docsize', 'config'].map(suffix => table + '_' + suffix)]),
])

function copySnapshot(source, target) {
  const files = [source, source + '-wal', source + '-journal']
  const versions = () => files.map(file => {
    try {
      const { size, mtimeNs, ctimeNs } = statSync(file, { bigint: true })
      return `${size}/${mtimeNs}/${ctimeNs}`
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      return null
    }
  })
  const before = versions()
  files.forEach((file, index) => {
    if (before[index] !== null) copyFileSync(file, target + file.slice(source.length))
  })
  if (versions().some((version, index) => version !== before[index])) {
    throw new Error('D1 changed while being copied. Stop local Wrangler and try again.')
  }
}

function sanitize(sqlite) {
  const tables = sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(row => row.name)
  for (const name of tables) {
    if (!publicTables.has(name) && !privateTables.has(name)) throw new Error(`Unclassified seed table: ${name}`)
  }
  transaction(sqlite, () => {
    // Let foreign key actions run, then clear standalone tables and historical remnants as well.
    for (const name of privateTables) {
      if (tables.includes(name)) sqlite.exec(`DELETE FROM "${name}"`)
    }
    sqlite.exec(`
      UPDATE saved_search_ids SET last_id = 0;
      UPDATE alert_state SET lease = NULL, lease_until = 0;
      UPDATE deal_alert_state SET lease = NULL, lease_until = 0;
      UPDATE notification_leases SET token = NULL, until_at = 0;
      UPDATE jobs SET lease_token = NULL, lease_until = NULL;
      UPDATE valuation_jobs SET lease = NULL, lease_until = 0;
      DELETE FROM sqlite_sequence WHERE name != 'd1_migrations';
    `)
    if (sqlite.prepare('PRAGMA foreign_key_check').get()) throw new Error('Seed failed foreign key validation')
  })
}

function main() {
  if (existsSync(output)) throw new Error(`Seed already exists at ${output}. Move it aside before replacing it.`)
  const sources = statSync(input).isFile() ? [input] : readdirSync(input, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.sqlite') && entry.name !== 'metadata.sqlite')
    .map(entry => join(entry.parentPath, entry.name))
  const staging = mkdtempSync(join(tmpdir(), 'auction-seed-'))
  try {
    const candidates = sources.flatMap((source, i) => {
      const path = join(staging, `${i}.sqlite`)
      copySnapshot(source, path)
      const sqlite = new DatabaseSync(path)
      try {
        if (!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'items'").get()) return []
        const { count } = sqlite.prepare('SELECT COUNT(*) AS count FROM items').get()
        return count ? [{ path, count }] : []
      } finally {
        sqlite.close()
      }
    }).sort((a, b) => b.count - a.count)
    if (!candidates.length) throw new Error('No local D1 database contains items')
    const [{ path, count }, second] = candidates
    if (second?.count === count) throw new Error('Multiple D1 databases tie for most items. Pass the intended .sqlite file explicitly.')
    const sqlite = new DatabaseSync(path)
    try {
      migrate(sqlite, join(root, 'migrations'))
      sanitize(sqlite)
      mkdirSync(dirname(output), { recursive: true, mode: 0o700 })
      const publication = mkdtempSync(join(dirname(output), '.seed-'))
      try {
        const clean = join(publication, 'auction.sqlite')
        sqlite.prepare('VACUUM INTO ?').run(clean)
        linkSync(clean, output)
      } finally {
        rmSync(publication, { recursive: true })
      }
    } finally {
      sqlite.close()
    }
    console.info(`Exported ${count} listings to ${output}`)
  } finally {
    rmSync(staging, { recursive: true })
  }
}

process.umask(0o077)
main()
