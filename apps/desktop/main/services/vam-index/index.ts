import { join, resolve } from 'node:path'
import type { ZipEntryInfo } from '@vamtidy/vam-formats'
import { VarManifestCache } from './manifest-cache'
import { ZipPool } from './zip-pool'

export const zipPool = new ZipPool()
let manifestCache: VarManifestCache | null = null

export function configureVamIndex(userDataDir: string): void {
  manifestCache ??= new VarManifestCache({
    // 不能叫 `cache`：Windows 下与 Chromium 的 `Cache` 是同一目录（大小写不敏感），
    // 浏览器缓存淘汰会把清单 JSON 一起删掉，实测启动一次就丢 300 个。
    cacheDir: join(userDataDir, 'var-manifests'),
    pool: zipPool
  })
}

export function getVamManifestCache(): VarManifestCache {
  if (!manifestCache) throw new Error('VAR 索引尚未初始化')
  return manifestCache
}

export async function closeVamIndex(): Promise<void> {
  await zipPool.closeAll()
}

export { VarManifestCache } from './manifest-cache'
export { ZipPool } from './zip-pool'
export { readZipEntries } from './fs-reader'

/** 读取包内单个条目；句柄池的统一出口（缩略图 / 文本 / 原图共用）。 */
export async function readZipEntry(filePath: string, entryName: string): Promise<Buffer> {
  const reader = await zipPool.acquire(filePath)
  try {
    return await reader.read(entryName)
  } finally {
    zipPool.release(reader)
  }
}

/**
 * 带缓存的中央目录读取 —— 优先走清单缓存（性能计划 S5）。
 *
 * `readZipEntries` 每调一次就重新 `open` 文件、读 EOCD、读整个中央目录。
 * `var.getThumbnail` / `var.getContent` / `var.getThumbnailPathOnly` /
 * `var.getAllImages` 与服饰索引各调一次，同一个包**在一次页面加载里可能被
 * 解析 3–4 遍**。清单缓存已经按 `size + mtime` 把「路径 → 条目」缓存在
 * 内存和磁盘，正是这里要的东西。
 *
 * 两处差异：清单只保留文件条目（目录对上述消费方无用）；清单没有
 * `compressedSize` / `offset`，这里补 0。需要真实偏移的调用方仍走
 * `readZipEntries`。
 */
export async function readZipEntriesCached(filePath: string): Promise<ZipEntryInfo[]> {
  const manifest = await getVamManifestCache().get(resolve(filePath))
  return manifest.entries.map((entry) => ({
    name: entry.path,
    size: entry.size,
    crc: entry.crc,
    compressedSize: 0,
    offset: 0,
    isDir: false
  }))
}

/**
 * 完整条目路径（文件 + 目录），供类型判定用。
 *
 * 原版 `parseCategory` / `parseCategoryList` 遍历中央目录全部条目，
 * 包括空目录条目（例：`Archer.QingYiShuYuan2025.1` 只有
 * `Custom/Atom/Person/Morphs/female/` 目录，没有变形文件，原版仍标 Looks）。
 * 普通列表/缩略图消费方继续用 `readZipEntriesCached`（只含文件）。
 */
export async function readZipEntryPathsCached(filePath: string): Promise<string[]> {
  const manifest = await getVamManifestCache().get(resolve(filePath))
  return [...manifest.entries.map((entry) => entry.path), ...(manifest.dirs ?? [])]
}
