import { describe, expect, it } from 'vitest'
import { publicCache, rateLimiter } from '../src/server/traffic'

describe('in-process rate limits', () => {
  it('counts each key separately and renews the 60-second allowance', async () => {
    let now = 0
    const publicRequests = rateLimiter(30, 60_000, 10, () => now)
    const logins = rateLimiter(8, 60_000, 10, () => now)
    for (const [limiter, count] of [[publicRequests, 30], [logins, 8]] as const) {
      for (let i = 0; i < count; i++) expect((await limiter.limit({ key: 'a' })).success).toBe(true)
      expect((await limiter.limit({ key: 'a' })).success).toBe(false)
      expect((await limiter.limit({ key: 'b' })).success).toBe(true)
    }
    now = 59_999
    expect((await logins.limit({ key: 'a' })).success).toBe(false)
    now = 60_000
    expect((await logins.limit({ key: 'a' })).success).toBe(true)
  })

  it('bounds new keys without letting exhausted keys evict each other', async () => {
    const limiter = rateLimiter(1, 60_000, 1)
    expect((await limiter.limit({ key: 'a' })).success).toBe(true)
    expect((await limiter.limit({ key: 'b' })).success).toBe(false)
    expect((await limiter.limit({ key: 'a' })).success).toBe(false)
  })
})

it('stores public JSON and rejects responses with cookies or oversized bodies', async () => {
  const cache = publicCache()
  const request = new Request('https://example.test/api/items')
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'public, s-maxage=30' }
  await cache.put(request, new Response('[]', { headers: { ...headers, 'Set-Cookie': 'session=secret' } }))
  expect(await cache.match(request)).toBeUndefined()
  await cache.put(request, new Response('a'.repeat(150_000), { headers }))
  expect(await cache.match(request)).toBeUndefined()
  await cache.put(request, new Response('[]', { headers }))
  expect(await (await cache.match(request))?.text()).toBe('[]')
  const withCookie = new Request(request, { headers: { Cookie: 'session=secret' } })
  expect(await cache.match(withCookie)).toBeUndefined()
  await cache.put(withCookie, new Response('[1]', { headers }))
  expect(await (await cache.match(request))?.text()).toBe('[]')
})
