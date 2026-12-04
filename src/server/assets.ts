import { createReadStream, readFileSync, realpath, realpathSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import { promisify } from 'node:util'

const realPath = promisify(realpath.native)

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.map': 'application/json', '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
}

export function assetPath(pathname: string): string | null {
  try {
    const path = decodeURIComponent(pathname)
    if (!path.startsWith('/') || path.startsWith('//') || /[\\%:\x00-\x1f\x7f]/.test(path)) return null
    // Hide dot files and the Cloudflare headers configuration itself.
    if (path.split('/').some(part => part.startsWith('.') || part === '_headers')) return null
    return path
  } catch {
    return null
  }
}

export function staticAssets(directory: string) {
  const root = realpathSync.native(directory)
  const configured = readFileSync(resolve(root, '_headers'), 'utf8').trimEnd().split(/\r?\n/)
  if (configured.shift() !== '/*') throw new Error('Expected global static asset headers')
  const shared = new Headers()
  for (const line of configured) {
    const header = /^\s+([^:]+):\s*(.+)$/.exec(line)
    if (!header) throw new Error('Invalid static asset header')
    shared.set(header[1], header[2])
  }
  const inside = root.endsWith(sep) ? root : root + sep
  const index = realpathSync.native(resolve(root, 'index.html'))
  if (!index.startsWith(inside)) throw new Error('Invalid static index path')
  return {
    async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const request = input instanceof Request && !init ? input : new Request(input, init)
      const path = assetPath(new URL(request.url).pathname)
      const headers = new Headers(shared)
      headers.set('Cache-Control', 'no-store')
      if (!path) return new Response(null, { status: 404, headers })
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        headers.set('Allow', 'GET, HEAD')
        return new Response(null, { status: 405, headers })
      }

      let file = path === '/' ? index : await realPath(resolve(root, '.' + path)).catch(() => null)
      if (file && file !== root && !file.startsWith(inside)) return new Response(null, { status: 404, headers })
      let details = file ? await stat(file).catch(() => null) : null
      if (!details?.isFile()) {
        if (path.startsWith('/assets/') || extname(path)) return new Response(null, { status: 404, headers })
        file = index
        details = await stat(index)
      }
      const type = types[extname(file!).toLowerCase()] ?? 'application/octet-stream'
      const immutable = file !== index && /^\/assets\/.+-[\w-]{8,}\.[\w.]+$/.test(path)
      headers.set('Content-Type', type)
      headers.set('Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache')
      headers.set('Content-Length', String(details.size))
      const body = request.method === 'HEAD' ? null : Readable.toWeb(createReadStream(file!))
      return new Response(body as ReadableStream<Uint8Array> | null, { headers })
    },
  }
}
