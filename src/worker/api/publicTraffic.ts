import { createMiddleware } from 'hono/factory'
import type { App } from './auth'
import { isLocal } from '../environment'

export const securityHeaders = {
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
}

export const personalizedPath = (path: string) => path === '/api/items' || path === '/api/deals' || /^\/api\/items\/\d+$/.test(path)

const queryKeys: Record<string, string[]> = {
  '/api/items': ['status', 'sort', 'limit', 'cursor', 'q', 'exclude', 'category', 'county', 'maxPrice', 'shipping', 'warning', 'summary'],
  '/api/deals': ['low', 'limit', 'cursor'],
  '/api/facets': ['status'],
  '/api/map': ['after'],
  '/api/status': [],
}

export const publicTraffic = createMiddleware<App>(async (c, next) => {
  const url = new URL(c.req.url)
  const path = url.pathname
  const isPublic = Object.hasOwn(queryKeys, path) || /^\/api\/items\/\d+(?:\/thumbnail)?$/.test(path)
  const isLogin = c.req.method === 'POST' && /^\/api\/auth\/(request|confirm|unsubscribe)$/.test(path)
  if ((!isPublic || !['GET', 'HEAD'].includes(c.req.method)) && !isLogin) return next()
  const local = isLocal(c.env)
  const ip = c.req.header('CF-Connecting-IP')
  const limiter = isLogin ? c.env.LOGIN_RATE_LIMIT : path.endsWith('/thumbnail') ? undefined : c.env.PUBLIC_RATE_LIMIT
  if (!local && ip && limiter) {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip))
    const key = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
    if (!(await limiter.limit({ key })).success) {
      return c.json({ error: 'rate_limited' }, 429, { 'Retry-After': '60' })
    }
  }
  if (isLogin) return next()
  if (url.search.length > 1800) return c.json({ error: 'invalid_search' }, 400)
  const seen = new Set<string>()
  for (const [key, value] of url.searchParams) {
    if (!(queryKeys[path] ?? []).includes(key) || (seen.has(key) && key !== 'warning') ||
      value.length > (key === 'q' || key === 'exclude' ? 200 : 100)) {
      return c.json({ error: 'invalid_search' }, 400)
    }
    seen.add(key)
  }
  if (url.searchParams.getAll('warning').length > 8) return c.json({ error: 'invalid_search' }, 400)
  if (path === '/api/status' && c.env.PUBLIC_CACHE) return next()

  const personalized = personalizedPath(path)
  const mayShare = !c.req.raw.headers.has('Cookie') && !c.req.raw.headers.has('Authorization')
  const edge = !local && mayShare && c.req.method === 'GET'
    ? c.env.PUBLIC_CACHE ?? (globalThis.caches as CacheStorage & { default?: Cache } | undefined)?.default : undefined
  url.searchParams.sort()
  const cacheKey = new Request(url)
  const hit = await edge?.match(cacheKey).catch(() => undefined)
  if (hit) return hit
  await next()
  if (!mayShare || c.res.status !== 200 || c.res.headers.has('Set-Cookie')) return
  const ttl = path.endsWith('/thumbnail') ? 3600 : path === '/api/facets' ? 120 : 30
  c.header('Cache-Control', `public, max-age=${personalized ? 0 : ttl}, s-maxage=${ttl}`)
  // Cookie-bearing requests bypass this cache entirely. The stored request is the anonymous URL.
  if (personalized) c.header('Vary', 'Cookie')
  if (edge) c.executionCtx.waitUntil(edge.put(cacheKey, c.res.clone()).catch(() => {}))
})
