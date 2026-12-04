import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { transaction } from './database.ts'

export function migrate(sqlite: DatabaseSync, directory: string) {
  sqlite.exec(`CREATE TABLE IF NOT EXISTS d1_migrations(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE,
    applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
  )`)
  const files = readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isFile() && /^\d+_.*\.sql$/.test(entry.name))
    .map(entry => entry.name).sort()
  if (!files.length) throw new Error('No database migrations found')
  const applied = sqlite.prepare('SELECT 1 FROM d1_migrations WHERE name = ?')
  const record = sqlite.prepare('INSERT INTO d1_migrations(name) VALUES (?)')
  for (const name of files) {
    transaction(sqlite, () => {
      if (applied.get(name)) return
      sqlite.exec(readFileSync(join(directory, name), 'utf8'))
      record.run(name)
    })
  }
}
