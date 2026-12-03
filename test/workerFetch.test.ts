import { readdirSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('keeps unsupported redirect options out of Worker fetch calls', () => {
  const root = new URL('../src/worker/', import.meta.url)
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.ts'))
  expect(files.length).toBeGreaterThan(0)
  for (const file of files) {
    const source = readFileSync(new URL(file.replaceAll('\\', '/'), root), 'utf8')
    expect(source, file).not.toMatch(/\bredirect\s*:\s*(['"`])error\1/)
  }
})
