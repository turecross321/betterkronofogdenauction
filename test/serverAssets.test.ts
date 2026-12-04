import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { assetPath, staticAssets } from '../src/server/assets'

describe('static assets', () => {
  let directory: string
  let assets: ReturnType<typeof staticAssets>
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'auction-assets-'))
    const dist = join(directory, 'dist')
    mkdirSync(join(dist, 'assets'), { recursive: true })
    copyFileSync('src/web/public/_headers', join(dist, '_headers'))
    writeFileSync(join(dist, 'index.html'), '<html>SPA</html>')
    writeFileSync(join(dist, 'assets/main-xJoYq791.js'), 'export {}')
    assets = staticAssets(dist)
  })
  afterEach(() => rmSync(directory, { recursive: true }))

  it('serves SPA routes with Cloudflare asset headers', async () => {
    const response = await assets.fetch('https://example.test/information')
    expect(await response.text()).toBe('<html>SPA</html>')
    expect(response.headers.get('Content-Type')).toContain('text/html')
    expect(response.headers.get('Content-Security-Policy')).toContain("default-src 'self'")
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow')
    expect(response.headers.get('Cache-Control')).toBe('no-cache')
  })

  it('serves immutable hashed files and supports HEAD', async () => {
    const url = 'https://example.test/assets/main-xJoYq791.js'
    const response = await assets.fetch(url)
    expect(response.headers.get('Content-Type')).toContain('text/javascript')
    expect(response.headers.get('Cache-Control')).toContain('immutable')
    expect(await response.text()).toBe('export {}')
    const head = await assets.fetch(url, { method: 'HEAD' })
    expect(head.headers.get('Content-Length')).toBe('9')
    expect(head.body).toBeNull()
    expect((await assets.fetch('https://example.test/assets/missing.js')).status).toBe(404)
  })

  it('rejects encoded traversal, internal files and symlinks out of dist', async () => {
    for (const path of ['/../private.txt', '/%2e%2e/private.txt', '/%2e%2e%2fprivate.txt',
      '/%2e%2e%5cprivate.txt', '/%252e%252e/private.txt', '/.env', '/_headers', '//other.test/']) {
      expect(assetPath(path)).toBeNull()
    }
    for (const path of ['/%2e%2e%2fprivate.txt', '/%2e%2e%5cprivate.txt', '/_headers']) {
      expect((await assets.fetch('https://example.test' + path)).status).toBe(404)
    }
    mkdirSync(join(directory, 'outside'))
    writeFileSync(join(directory, 'outside', 'secret.txt'), 'secret')
    symlinkSync(join(directory, 'outside'), join(directory, 'dist', 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
    expect((await assets.fetch('https://example.test/linked/secret.txt')).status).toBe(404)
  })
})
