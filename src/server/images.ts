import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { ImageStore } from '../worker/environment'

/** Stores full-size lot images on disk under `<root>/<itemId>/<position>.jpg`. */
export function fileImageStore(root: string): ImageStore {
  const base = resolve(root)
  const filePath = (itemId: number, position: number) => {
    if (!Number.isSafeInteger(itemId) || itemId < 0 || !Number.isSafeInteger(position) || position < 0) {
      throw new RangeError('Invalid image key')
    }
    return join(base, String(itemId), `${position}.jpg`)
  }
  return {
    async get(itemId, position) {
      try {
        return new Uint8Array(await readFile(filePath(itemId, position)))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
      }
    },
    async put(itemId, position, bytes) {
      const target = filePath(itemId, position)
      const dir = join(base, String(itemId))
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const temp = `${target}.${process.pid}.${Date.now()}.tmp`
      await writeFile(temp, bytes, { mode: 0o600 })
      await rename(temp, target)
    },
    async has(itemId, position) {
      try {
        const info = await stat(filePath(itemId, position))
        return info.isFile() && info.size > 0
      } catch {
        return false
      }
    },
  }
}
