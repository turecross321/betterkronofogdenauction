import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { isIP } from 'node:net'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import { assetPath } from './assets'

const bodyLimit = 4096
const deadlineMs = 20_000

function reject(response: ServerResponse, status: number) {
  if (response.headersSent) {
    response.destroy()
    return
  }
  response.writeHead(status, { 'Connection': 'close', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
  response.end()
}

async function serve(
  incoming: IncomingMessage, response: ServerResponse, signal: AbortSignal, origin: string,
  dispatch: (request: Request) => Response | Promise<Response>, trustTunnel: boolean,
) {
  const target = incoming.url ?? ''
  if (!assetPath(target.split('?')[0]) || target.includes('#')) return reject(response, 400)
  const method = incoming.method ?? 'GET'
  const headers = new Headers()
  for (const [name, value] of Object.entries(incoming.headersDistinct)) {
    if (name === 'host' || name === 'cf-connecting-ip') continue
    for (const part of value ?? []) headers.append(name, part)
  }
  const ips = incoming.headersDistinct['cf-connecting-ip']
  if (trustTunnel && ips?.length === 1 && isIP(ips[0])) headers.set('CF-Connecting-IP', ips[0])

  const length = Number(headers.get('Content-Length') ?? 0)
  if (length > bodyLimit) return reject(response, 413)
  const hasBody = length > 0 || headers.has('Transfer-Encoding')
  if (hasBody && (method === 'GET' || method === 'HEAD')) return reject(response, 400)
  let body: ArrayBuffer | undefined
  if (hasBody) {
    const chunks: Buffer[] = []
    let bytes = 0
    for await (const chunk of incoming.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
      bytes += chunk.length
      if (bytes > bodyLimit) return reject(response, 413)
      chunks.push(chunk)
    }
    body = Uint8Array.from(Buffer.concat(chunks, bytes)).buffer
  }
  signal.throwIfAborted()
  const request = new Request(origin + target, { method, headers, body, signal })
  const result = await dispatch(request)
  if (signal.aborted) {
    await result.body?.cancel()
    return
  }
  for (const [name, value] of result.headers) {
    if (name !== 'set-cookie') response.setHeader(name, value)
  }
  const cookies = result.headers.getSetCookie()
  if (cookies.length) response.setHeader('Set-Cookie', cookies)
  response.statusCode = result.status
  if (method === 'HEAD' || !result.body) {
    await result.body?.cancel()
    response.end()
    return
  }
  await pipeline(Readable.fromWeb(result.body as NodeReadableStream<Uint8Array>), response, { signal })
}

export function httpServer(origin: string, dispatch: (request: Request) => Response | Promise<Response>, trustTunnel: boolean) {
  const active = new Set<Promise<void>>()
  const server = createServer({
    maxHeaderSize: 16_384, headersTimeout: 10_000, requestTimeout: deadlineMs,
    connectionsCheckingInterval: 1000, keepAliveTimeout: 5000,
  }, (incoming, response) => {
    const abort = new AbortController()
    const timer = setTimeout(() => {
      reject(response, 504)
      abort.abort()
    }, deadlineMs)
    response.once('close', () => {
      clearTimeout(timer)
      if (!response.writableFinished) abort.abort()
    })
    const task = serve(incoming, response, abort.signal, origin, dispatch, trustTunnel).catch(error => {
      if (abort.signal.aborted || response.destroyed) return
      console.error('HTTP request failed', error)
      reject(response, 500)
    }).finally(() => {
      clearTimeout(timer)
      active.delete(task)
    })
    active.add(task)
  })
  server.maxConnections = 128
  return {
    server,
    async close() {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
      await Promise.all(active)
    },
  }
}
