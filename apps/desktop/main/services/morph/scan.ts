import { readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { classifyMorphPath } from '@vamtidy/vam-formats'
import { getVamManifestCache } from '../vam-index'

/**
 * 列出库根下**含人物变形**的 VAR（alignment-plan A6 的扫描入口）。
 *
 * 判据只有一条：中央目录里存在 `classifyMorphPath` 认得的条目。
 * 全库实测 4,137 个 VAR 里 1,204 个含变形、82 个是纯变形包。
 *
 * 限并发 8：清单缓存命中时不重新打开 zip，冷启动时也不过 8 个句柄。
 */

const CONCURRENCY = 8

export interface MorphPackageEntry {
  varPath: string
  fileName: string
}

async function walkVars(root: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (dir: string): Promise<void> => {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) await walk(full)
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.var')) out.push(full)
    }
  }
  await walk(join(root, 'AddonPackages'))
  return out.sort()
}

export async function listMorphPackages(root: string): Promise<MorphPackageEntry[]> {
  const files = await walkVars(root)
  const cache = getVamManifestCache()
  const found: MorphPackageEntry[] = []

  for (let index = 0; index < files.length; index += CONCURRENCY) {
    const chunk = files.slice(index, index + CONCURRENCY)
    await Promise.all(
      chunk.map(async (varPath) => {
        try {
          const manifest = await cache.get(varPath)
          if (!manifest.entries.some((entry) => classifyMorphPath(entry.path) !== null)) return
          found.push({ varPath, fileName: basename(varPath) })
        } catch {
          // 坏包跳过，不阻塞整批（真实库里存在无法打开的 VAR）
        }
      })
    )
  }

  return found.sort((a, b) => a.fileName.localeCompare(b.fileName))
}
