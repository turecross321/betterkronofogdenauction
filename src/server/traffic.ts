export function rateLimiter(limit: number, periodMs: number, capacity = 4096, now = Date.now): RateLimit {
  const keys = new Map<string, number>()
  let expires = 0
  return {
    async limit({ key }) {
      const time = now()
      if (time >= expires) {
        keys.clear()
        expires = (Math.floor(time / periodMs) + 1) * periodMs
      }
      const hits = keys.get(key) ?? 0
      if (hits >= limit || (hits === 0 && keys.size >= capacity)) return { success: false }
      keys.set(key, hits + 1)
      return { success: true }
    },
  }
}

export function publicCache(): Pick<Cache, 'match' | 'put'> {
  const entries = new Map<string, { bytes: Uint8Array<ArrayBuffer>; headers: Headers; expires: number }>()
  const maxBytes = 2 * 1024 * 1024
  const maxBody = 128 * 1024
  let used = 0
  function cacheKey(input: RequestInfo | URL) {
    const request = input instanceof Request ? input : new Request(input)
    if (request.method === 'GET' && !request.headers.has('Cookie') && !request.headers.has('Authorization')) {
      return request.url
    }
  }
  function remove(key: string) {
    const entry = entries.get(key)
    if (entry) used -= entry.bytes.byteLength
    entries.delete(key)
  }
  return {
    async match(request) {
      const key = cacheKey(request)
      if (!key) return undefined
      const entry = entries.get(key)
      if (!entry || entry.expires <= Date.now()) {
        remove(key)
        return undefined
      }
      return new Response(entry.bytes.slice(), { headers: entry.headers })
    },
    async put(request, response) {
      const headers = response.headers
      const control = headers.get('Cache-Control') ?? ''
      const ttl = Number(/\bs-maxage=(\d+)/.exec(control)?.[1])
      if (!response.body) return
      const reader = response.body.getReader()
      try {
        const key = cacheKey(request)
        if (!key || !ttl || !/\bpublic\b/.test(control) || /\b(?:no-store|private)\b/.test(control) ||
          response.status !== 200 || headers.has('Set-Cookie') || !headers.get('Content-Type')?.startsWith('application/json')) return
        const chunks: Uint8Array[] = []
        let length = 0
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          length += value.byteLength
          if (length > maxBody) return
          chunks.push(value)
        }
        const bytes = new Uint8Array(length)
        let offset = 0
        for (const chunk of chunks) {
          bytes.set(chunk, offset)
          offset += chunk.byteLength
        }
        remove(key)
        while (used + length > maxBytes || entries.size >= 64) remove(entries.keys().next().value!)
        entries.set(key, { bytes, headers: new Headers(headers), expires: Date.now() + ttl * 1000 })
        used += length
      } finally {
        // A cloned response may still be streaming to the client on the other branch.
        void reader.cancel().catch(() => {})
        reader.releaseLock()
      }
    },
  }
}
