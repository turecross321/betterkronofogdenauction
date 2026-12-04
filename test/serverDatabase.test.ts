import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { bindDatabase, openDatabase } from '../src/server/database'
import { migrate } from '../src/server/migrations'

describe('SQLite D1 binding', () => {
  let sqlite: DatabaseSync
  beforeEach(() => {
    sqlite = openDatabase(':memory:')
    sqlite.exec('CREATE TABLE example (id INTEGER PRIMARY KEY, label TEXT UNIQUE, bytes BLOB)')
  })
  afterEach(() => sqlite.close())

  it('binds reused and out-of-order slots, booleans and BLOBs', async () => {
    const db = bindDatabase(sqlite)
    const inserted = await db.prepare(`
      INSERT INTO example(label, bytes) VALUES (?2, ?1)
      RETURNING id, label, bytes, ?2 || '?' AS repeated, ? AS flag /* ?99 */
    `).bind(new Uint8Array([0, 7, 255]).buffer, 'one', true).all()
    expect(inserted.results).toEqual([{ id: 1, label: 'one', bytes: [0, 7, 255], repeated: 'one?', flag: 1 }])
    expect(inserted.meta).toMatchObject({ changes: 1, changed_db: true, last_row_id: 1 })
    expect(await db.prepare('SELECT ?3 AS number').bind(null, null, 3).first('number')).toBe(3)
    await expect(db.prepare('SELECT ?2').bind(1).all()).rejects.toThrow('Wrong number')
    await expect(db.prepare('SELECT id FROM example').first('missing')).rejects.toThrow('column not found')
    expect(await db.prepare('SELECT id FROM example WHERE id = 2').first()).toBeNull()
  })

  it('returns raw rows, retaining duplicate names and empty result headers', async () => {
    const db = bindDatabase(sqlite)
    const statement = db.prepare("SELECT 1 AS x, x'00ff' AS x")
    expect(await statement.raw({ columnNames: true })).toEqual([['x', 'x'], [1, [0, 255]]])
    expect(await statement.first('x')).toEqual([0, 255])
    expect(await db.prepare('SELECT id, label FROM example').raw({ columnNames: true })).toEqual([['id', 'label']])
  })

  it('commits writes in order and rolls back a whole batch before other queries run', async () => {
    const db = bindDatabase(sqlite)
    const insert = db.prepare('INSERT INTO example(label) VALUES (?)')
    const labels = db.prepare('SELECT label FROM example ORDER BY id')
    const [write, read] = await db.batch([insert.bind('kept'), labels])
    expect(write.meta.changes).toBe(1)
    expect(read).toMatchObject({ results: [{ label: 'kept' }], meta: { changes: 0, changed_db: false } })
    const [failed, outside] = await Promise.allSettled([db.batch([insert.bind('rolled back'), insert.bind('kept')]), labels.all()])
    expect(failed.status).toBe('rejected')
    expect(outside).toMatchObject({ status: 'fulfilled', value: { results: [{ label: 'kept' }] } })
    expect((await db.prepare("INSERT OR IGNORE INTO example(label) VALUES ('kept')").run()).meta.changes).toBe(0)
  })
})

describe('SQLite migrations', () => {
  it('installs the application schema once', () => {
    const sqlite = openDatabase(':memory:')
    try {
      migrate(sqlite, resolve('migrations'))
      expect(sqlite.prepare("SELECT name FROM sqlite_schema WHERE name = 'items_facets'").get()).toBeTruthy()
      migrate(sqlite, resolve('migrations'))
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM d1_migrations').get()?.n).toBe(11)
    } finally { sqlite.close() }
  })

  it('honors Wrangler history and atomically rolls back a failed migration', () => {
    const directory = mkdtempSync(join(tmpdir(), 'auction-migrations-'))
    const sqlite = openDatabase(':memory:')
    try {
      sqlite.exec(`CREATE TABLE d1_migrations (
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE,
        applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
      ); INSERT INTO d1_migrations(name) VALUES ('0001_existing.sql')`)
      writeFileSync(join(directory, '0001_existing.sql'), 'invalid SQL')
      writeFileSync(join(directory, '0002_next.sql'), 'CREATE TABLE new_table (id INTEGER PRIMARY KEY);')
      writeFileSync(join(directory, '0003_broken.sql'), 'CREATE TABLE rolled_back (id INTEGER); invalid SQL')
      expect(() => migrate(sqlite, directory)).toThrow()
      expect(sqlite.prepare("SELECT name FROM sqlite_schema WHERE name IN ('new_table', 'rolled_back')").all())
        .toEqual([{ name: 'new_table' }])
      expect(sqlite.prepare('SELECT name FROM d1_migrations ORDER BY id').all())
        .toEqual([{ name: '0001_existing.sql' }, { name: '0002_next.sql' }])
    } finally {
      sqlite.close()
      rmSync(directory, { recursive: true })
    }
  })
})
