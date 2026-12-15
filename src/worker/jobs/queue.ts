export const MINUTE = 60_000
export const LIST_INTERVAL = 30 * MINUTE
export const MAPPING_INTERVAL = 24 * 60 * MINUTE
export const OUTCOME_DELAY = 2 * MINUTE
export const OUTCOME_ATTEMPTS = 12

export type CrawlJob = { kind: 'discover' }
  | { kind: 'list'; auctionId: string; page: number }
  | { kind: 'map'; auctionId: string; page: number; filter: 'category' | 'county'; code: string }
  | { kind: 'detail'; id: number }
  | { kind: 'outcome'; id: number }
  | { kind: 'bids'; id: number }

export interface Lease {
  id: string
  job: CrawlJob
  attempts: number
  token: string
}

function jobId(job: CrawlJob): string {
  switch (job.kind) {
    case 'discover': return 'discover'
    case 'list': return `list:${job.auctionId}:${job.page}`
    case 'map': return `map:${job.auctionId}:${job.filter}:${job.code}:${job.page}`
    case 'detail': return `detail:${job.id}`
    case 'outcome': return `outcome:${job.id}`
    case 'bids': return `bids:${job.id}`
  }
}

const priority = { discover: 0, list: 1, map: 2, detail: 3, outcome: 2, bids: 4 }

export function enqueue(db: D1Database, jobs: CrawlJob[], now: number): D1PreparedStatement {
  return db.prepare(`
    INSERT OR IGNORE INTO jobs(id, kind, payload, priority, run_at)
    SELECT json_extract(value, '$[0]'), json_extract(value, '$[1].kind'),
      json_extract(value, '$[1]'), json_extract(value, '$[2]'), ?1 FROM json_each(?2)
  `).bind(now, JSON.stringify(jobs.map(job => [jobId(job), job, priority[job.kind]])))
}

export function queueDetails(db: D1Database, ids: string, now: number): D1PreparedStatement {
  return db.prepare(`
    INSERT OR IGNORE INTO jobs(id, kind, payload, priority, run_at)
    SELECT 'detail:' || i.id, 'detail', json_object('kind', 'detail', 'id', i.id), ?1, ?2
    FROM json_each(?3) AS incoming JOIN items i ON i.id = json_extract(incoming.value, '$[0]')
    WHERE i.detailed_at IS NULL
  `).bind(priority.detail, now, ids)
}

export function queueOutcomes(
  db: D1Database, eligible: string, [cutoff, stillOpen, observedAt]: [number, string, number],
): D1PreparedStatement {
  return db.prepare(`
    INSERT INTO jobs(id, kind, payload, priority, run_at)
    SELECT 'outcome:' || id, 'outcome', json_object('kind', 'outcome', 'id', id), ?4, ?5
    FROM items WHERE ${eligible}
    ON CONFLICT(id) DO UPDATE SET run_at = excluded.run_at, attempts = 0, lease_token = NULL, lease_until = NULL
  `).bind(cutoff, stillOpen, observedAt, priority.outcome, observedAt + OUTCOME_DELAY)
}

export async function claim(db: D1Database, now: number): Promise<Lease | null> {
  const token = crypto.randomUUID()
  const row = await db.prepare(`
    UPDATE jobs SET lease_token = ?1, lease_until = ?2
    WHERE id = (
      SELECT id FROM jobs WHERE run_at <= ?3 AND (lease_until IS NULL OR lease_until <= ?3)
      ORDER BY priority, run_at, LENGTH(id) DESC, id DESC LIMIT 1
    )
    RETURNING id, payload, attempts
  `).bind(token, now + 5 * MINUTE, now).first<{ id: string; payload: string; attempts: number }>()
  return row && { id: row.id, job: JSON.parse(row.payload) as CrawlJob, attempts: row.attempts, token }
}

export function finish(db: D1Database, lease: Lease, now: number): D1PreparedStatement {
  if (lease.job.kind === 'discover') {
    return db.prepare(`
      UPDATE jobs SET run_at = ?, attempts = 0, lease_token = NULL, lease_until = NULL
      WHERE id = ? AND lease_token = ?
    `).bind(now + LIST_INTERVAL, lease.id, lease.token)
  }
  return db.prepare('DELETE FROM jobs WHERE id = ? AND lease_token = ?').bind(lease.id, lease.token)
}

export function retry(db: D1Database, lease: Lease, now: number): D1PreparedStatement {
  const delay = Math.min(60, 2 ** Math.min(lease.attempts, 6)) * MINUTE
  return db.prepare(`
    UPDATE jobs SET run_at = ?, attempts = attempts + 1, lease_token = NULL, lease_until = NULL
    WHERE id = ? AND lease_token = ?
  `).bind(now + delay, lease.id, lease.token)
}
