import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'

export function dailyBackup(sqlite: DatabaseSync, directory: string, now = new Date()) {
  const name = `auction-${now.toISOString().slice(0, 10)}.sqlite`
  const destination = join(directory, name)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const pending = join(directory, '.backup-in-progress')
  rmSync(pending, { force: true })
  if (!existsSync(destination)) {
    try {
      sqlite.prepare('VACUUM INTO ?').run(pending)
      const file = openSync(pending, 'r+')
      try { fsyncSync(file) } finally { closeSync(file) }
      renameSync(pending, destination)
    } finally {
      rmSync(pending, { force: true })
    }
  }
  for (const old of readdirSync(directory).filter(name => /^auction-\d{4}-\d{2}-\d{2}\.sqlite$/.test(name)).sort().reverse().slice(7)) {
    rmSync(join(directory, old))
  }
}
