import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { traderaCategories, traderaLeaves } from '../src/worker/valuation/traderaCategories.ts'
import { matchTradera } from '../src/worker/valuation/traderaMatch.ts'
import type { Lot } from '../src/worker/valuation/matching.ts'

const [tsv, database] = process.argv.slice(2)
if (!tsv || !database) throw new Error('Usage: node scripts/tradera-audit.ts <leaves.tsv> <local SQLite copy>')

interface Node { id: number; name: string; childCategories: Node[] }
const leaves = readFileSync(tsv, 'utf8').trim().split(/\r?\n/).map(line => {
  const [id, path] = line.split('\t')
  if (!Number.isSafeInteger(Number(id)) || !path) throw new Error('Invalid TSV entry')
  return { id: Number(id), path: path.split(' > ') }
})
for (const [id, name, parent] of Object.values(traderaCategories)) {
  const matches = leaves.filter(leaf => leaf.path.at(-1) === name && (!parent || leaf.path.at(-2) === parent))
  if (matches.length !== 1 || matches[0].id !== id) throw new Error('Unresolved Tradera leaf: ' + name)
}
const tree: Node[] = []
for (const { id, path } of leaves) {
  let children = tree
  for (const [offset, name] of path.entries()) {
    let node = children.find(entry => entry.name === name)
    if (!node) {
      node = { id: 0, name, childCategories: [] }
      children.push(node)
    }
    if (offset === path.length - 1) node.id = id
    children = node.childCategories
  }
}
const bytes = new TextEncoder().encode(JSON.stringify(tree))
const decoder = new TextDecoder()
const reduce = () => JSON.stringify(traderaLeaves(JSON.parse(decoder.decode(bytes))))
const cache = reduce()
if (Object.keys(JSON.parse(cache)).length !== Object.keys(traderaCategories).length) throw new Error('Incomplete mapping')
for (let run = 0; run < 50; run++) reduce()
const samples = Array.from({ length: 100 }, () => {
  const started = process.hrtime.bigint()
  reduce()
  return Number(process.hrtime.bigint() - started) / 1e6
}).sort((a, b) => a - b)
const cpu = (() => {
  const start = process.cpuUsage()
  for (let run = 0; run < 300; run++) reduce()
  const duration = process.cpuUsage(start)
  return (duration.user + duration.system) / 300_000
})()

const db = new DatabaseSync(database, { readOnly: true })
try {
  const lots = db.prepare(`SELECT id, title, description, category_id, leaf_category_id, regnr, warning_tags
    FROM items WHERE status = 'active'`).all() as unknown as Lot[]
  const matched = lots.flatMap(lot => matchTradera(lot)?.category ?? [])
  const byCategory: Record<string, number> = {}
  for (const category of matched) byCategory[category] = (byCategory[category] ?? 0) + 1
  console.log(JSON.stringify({ topCategories: tree.length, leaves: leaves.length, treeBytes: bytes.length,
    categoryIds: Object.keys(traderaCategories).length, cacheBytes: Buffer.byteLength(cache),
    meanCpuMs: cpu, wallP95Ms: samples[94],
    active: lots.length, mapped: matched.length, byCategory }, null, 2))
} finally {
  db.close()
}
