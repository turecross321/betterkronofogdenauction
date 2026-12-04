import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from 'node:sqlite'

export function openDatabase(path: string) {
  const sqlite = new DatabaseSync(path)
  sqlite.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON')
  return sqlite
}

export function transaction<T>(sqlite: DatabaseSync, work: () => T): T {
  sqlite.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    sqlite.exec('COMMIT')
    return result
  } catch (error) {
    if (sqlite.isTransaction) sqlite.exec('ROLLBACK')
    throw error
  }
}

function input(value: unknown): SQLInputValue {
  if (value === null || typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'boolean') return Number(value)
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0))
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice()
  if (Array.isArray(value) && value.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
    return Uint8Array.from(value)
  }
  throw new TypeError('Unsupported D1 parameter')
}

const output = (value: SQLOutputValue) => value instanceof Uint8Array ? Array.from(value) : value

// Keep SQLite's slot numbering for mixed ? and ?N, including repeated slots and gaps.
// Named bindings avoid differences in how Node versions bind numbered parameters.
function parameters(query: string) {
  let count = 0
  const slots = new Set<number>()
  const sql = query.replace(/'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|--[^\r\n]*|\/\*[\s\S]*?\*\/|\?(\d*)/g, (token, digits?: string) => {
    if (digits === undefined) return token
    const slot = digits === '' ? count + 1 : Number(digits)
    if (slot < 1 || slot > 32766) throw new RangeError('Invalid SQLite parameter number')
    count = Math.max(count, slot)
    slots.add(slot)
    return `:d1_${slot}`
  })
  return { sql, count, slots }
}

export function bindDatabase(sqlite: DatabaseSync): D1Database {
  const stats = sqlite.prepare('SELECT total_changes() AS total, changes() AS changes, last_insert_rowid() AS lastId')
  const size = sqlite.prepare('SELECT page_count * page_size AS bytes FROM pragma_page_count(), pragma_page_size()')
  const cache = new Map<string, ReturnType<typeof compile>>()
  const owned = new WeakMap<D1PreparedStatement, () => D1Result>()

  function compile(query: string) {
    const { sql, count, slots } = parameters(query)
    return { statement: sqlite.prepare(sql), count, slots }
  }

  function prepare(query: string): D1PreparedStatement {
    let compiled = cache.get(query)
    if (!compiled) {
      compiled = compile(query)
      if (cache.size >= 128) cache.delete(cache.keys().next().value!)
      cache.set(query, compiled)
    }
    const { statement, count, slots } = compiled
    function bound(values: SQLInputValue[] = []): D1PreparedStatement {
      function args() {
        if (values.length !== count) throw new RangeError('Wrong number of D1 parameters')
        return Object.fromEntries([...slots].map(slot => [`:d1_${slot}`, values[slot - 1]]))
      }
      function rows() {
        statement.setReturnArrays(false)
        return statement.all(args()).map(row =>
          Object.fromEntries(Object.entries(row).map(([key, value]) => [key, output(value)])))
      }
      function execute<T>(): D1Result<T> {
        const start = performance.now()
        const before = stats.get()!
        const results = rows() as T[]
        const after = stats.get()!
        const written = Number(after.total) - Number(before.total)
        return {
          success: true, results, meta: {
            duration: performance.now() - start, size_after: Number(size.get()!.bytes),
            // SQLite exposes logical changes and returned rows, rather than D1's billing counters.
            rows_read: results.length, rows_written: written, changes: written ? Number(after.changes) : 0,
            last_row_id: Number(after.lastId), changed_db: written > 0,
          },
        }
      }
      async function first<T>(column?: string): Promise<T | null> {
        const row = rows()[0]
        if (!row) return null
        if (column === undefined) return row as T
        if (!Object.hasOwn(row, column)) throw new Error(`D1 column not found: ${column}`)
        return row[column] as T
      }
      async function raw<T>(options: { columnNames: true }): Promise<[string[], ...T[]]>
      async function raw<T>(options?: { columnNames?: false }): Promise<T[]>
      async function raw<T>({ columnNames = false } = {}): Promise<T[] | [string[], ...T[]]> {
        statement.setReturnArrays(true)
        const tuples = statement.all(args()) as unknown as SQLOutputValue[][]
        const result = tuples.map(row => row.map(output)) as T[]
        return columnNames ? [statement.columns().map(column => column.name), ...result] : result
      }
      const prepared: D1PreparedStatement = {
        bind: (...params) => bound(params.map(input)),
        first,
        all: async <T>() => execute<T>(),
        run: async <T>() => execute<T>(),
        raw,
      }
      owned.set(prepared, execute)
      return prepared
    }
    return bound()
  }
  const db = {
    prepare,
    async batch<T>(statements: D1PreparedStatement[]) {
      // The entire transaction runs synchronously on the only connection.
      return transaction(sqlite, () => statements.map(statement => {
        const execute = owned.get(statement)
        if (!execute) throw new TypeError('D1 batch requires statements from this database')
        return execute() as D1Result<T>
      }))
    },
  } satisfies Pick<D1Database, 'prepare' | 'batch'>
  return db as D1Database
}
