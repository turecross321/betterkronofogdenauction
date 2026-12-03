export type RequestJson = typeof fetch
type Provider = 'auctionet' | 'tradera'
const minute = 60_000
export const hour = 60 * minute
const day = 24 * hour

export function validPrice(price: unknown): price is number {
  return typeof price === 'number' && Number.isFinite(price) && price >= 1 && price <= 999_999_999
}

async function boundedJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Empty pricing response')
  const decoder = new TextDecoder()
  const chunks: string[] = []
  let bytes = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return JSON.parse(chunks.join('') + decoder.decode())
    bytes += value.byteLength
    if (bytes > 1_048_576) {
      await reader.cancel()
      throw new Error('Pricing response is too large')
    }
    chunks.push(decoder.decode(value, { stream: true }))
  }
}

export async function requestProvider<T>(
  db: D1Database, provider: Provider, url: URL, parse: (body: unknown) => T,
  request: RequestJson, headers?: Record<string, string>, clock = Date.now,
): Promise<{ data: T } | undefined> {
  const now = clock()
  // The Tradera quota counts every request, including category refreshes and failed attempts.
  const reservation = provider === 'tradera'
    ? await db.batch([
      db.prepare('DELETE FROM tradera_requests WHERE at <= ?').bind(now - day),
      db.prepare(
        'UPDATE valuation_providers SET next_at = ? WHERE provider = ? AND next_at <= ? ' +
        'AND (SELECT count(*) FROM tradera_requests) < 450 ' +
        'AND (SELECT count(*) FROM tradera_requests WHERE at > ?) < 8 RETURNING failures',
      ).bind(now + 10_000, provider, now, now - minute),
      db.prepare('INSERT OR IGNORE INTO tradera_requests SELECT ? WHERE changes() = 1').bind(now),
    ]).then(results => results[1].results[0] as { failures: number } | undefined)
    : await db.prepare(
      'UPDATE valuation_providers SET next_at = ?1, request_day = ?2, ' +
      'requests_today = CASE WHEN request_day = ?2 THEN requests_today + 1 ELSE 1 END ' +
      "WHERE provider = 'auctionet' AND next_at <= ?3 AND (request_day < ?2 OR requests_today < 40) RETURNING failures",
    ).bind(now + minute, Math.floor(now / day), now).first<{ failures: number }>()
  if (!reservation) return
  let retryAfter = 0
  try {
    const response = await request(url, { headers, signal: AbortSignal.timeout(3500), redirect: 'manual' })
    if (!response.ok) {
      const retry = response.headers.get('Retry-After')
      if (retry) retryAfter = /^\d{1,8}$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - clock()
      await response.body?.cancel()
      throw new Error('Unsuccessful price lookup')
    }
    const data = parse(await boundedJson(response))
    if (reservation.failures) {
      await db.prepare('UPDATE valuation_providers SET failures = 0 WHERE provider = ?').bind(provider).run()
    }
    return { data }
  } catch {
    const delay = Math.max((2 ** Math.min(reservation.failures, 8)) * 5 * minute, retryAfter || 0)
    await db.prepare(
      'UPDATE valuation_providers SET failures = failures + 1, next_at = MAX(next_at, ?) WHERE provider = ?',
    ).bind(clock() + delay, provider).run()
  }
}
