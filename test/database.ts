import type { DatabaseSync, SQLInputValue } from 'node:sqlite'

// Run the actual D1 SQL against SQLite without starting a server or using the network.
export function bindDatabase(sqlite: DatabaseSync): D1Database {
  function prepare(sql: string, values: SQLInputValue[] = []) {
    const execute = () => ({ results: sqlite.prepare(sql).all(...values) })
    return {
      bind: (...params: SQLInputValue[]) => prepare(sql, params),
      execute,
      async all() { return execute() },
      async first(column?: string) {
        const row = sqlite.prepare(sql).get(...values)
        return column ? row?.[column] ?? null : row ?? null
      },
      async run() { return sqlite.prepare(sql).run(...values) },
    }
  }
  return {
    prepare,
    async batch(statements: ReturnType<typeof prepare>[]) {
      sqlite.exec('BEGIN')
      try {
        const results = []
        for (const statement of statements) results.push(statement.execute())
        sqlite.exec('COMMIT')
        return results
      } catch (error) {
        sqlite.exec('ROLLBACK')
        throw error
      }
    },
  } as unknown as D1Database
}
