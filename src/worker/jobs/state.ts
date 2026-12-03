export function recordSuccess(db: D1Database, source: string, at: number, count: number | null): D1PreparedStatement {
  return db.prepare(`
    INSERT INTO sync_state(source, last_attempt_at, last_success_at, last_count) VALUES (?1, ?2, ?2, ?3)
    ON CONFLICT(source) DO UPDATE SET last_attempt_at = excluded.last_attempt_at,
      last_success_at = excluded.last_success_at, last_count = excluded.last_count,
      consecutive_failures = 0, last_error = NULL
    WHERE sync_state.last_attempt_at < excluded.last_attempt_at
  `).bind(source, at, count)
}

export function recordFailure(db: D1Database, source: string, at: number, error: unknown): D1PreparedStatement {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 240)
  return db.prepare(`
    INSERT INTO sync_state(source, last_attempt_at, consecutive_failures, last_error) VALUES (?, ?, 1, ?)
    ON CONFLICT(source) DO UPDATE SET last_attempt_at = excluded.last_attempt_at,
      consecutive_failures = sync_state.consecutive_failures + 1, last_error = excluded.last_error
    WHERE sync_state.last_attempt_at < excluded.last_attempt_at
  `).bind(source, at, message)
}
