import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type {
  ClothingCacheMeta,
  ClothingItem,
  ClothingPageRequest,
  ClothingPageResult,
  UnindexedClothingVar
} from '@vamtidy/contracts'
import { extractClothingItems, hasClothing } from '@vamtidy/vam-formats'
import { getVamManifestCache, readZipEntries, zipPool } from '../vam-index'
import type { ManifestReaderPool, VarManifestCache } from '../vam-index/manifest-cache'

/**
 * 服饰索引服务。
 *
 * 索引以「VAR 内服饰物品目录」为条目，持久化到 userData/clothing-index.json。
 * 未索引检测比对 VAR 的 size+mtime：包更新后索引视为过期，重新进入待索引列表。
 * 取数复用 VAR 清单缓存（中央目录），缩略图复用 ZIP 句柄池，不解包整包。
 */

interface IndexedVar {
  fileSize: number
  fileMtimeMs: number
  scannedAt: number
  items: ClothingItem[]
}

interface IndexFile {
  schemaVersion: 1
  vars: Record<string, IndexedVar>
}

const SCHEMA_VERSION = 1 as const
const MAX_THUMB_BYTES = 4 * 1024 * 1024

function emptyIndex(): IndexFile {
  return { schemaVersion: SCHEMA_VERSION, vars: {} }
}

function isIndexFile(value: unknown): value is IndexFile {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<IndexFile>
  return candidate.schemaVersion === SCHEMA_VERSION && typeof candidate.vars === 'object'
}

export class ClothingIndexService {
  private data: IndexFile | null = null

  constructor(
    private readonly options: {
      indexPath: string
      manifestCache: VarManifestCache
      pool: ManifestReaderPool
    }
  ) {}

  private async load(): Promise<IndexFile> {
    if (this.data) return this.data
    try {
      const parsed: unknown = JSON.parse(await readFile(this.options.indexPath, 'utf8'))
      this.data = isIndexFile(parsed) ? parsed : emptyIndex()
    } catch {
      this.data = emptyIndex()
    }
    return this.data
  }

  private async persist(): Promise<void> {
    if (!this.data) return
    const json = JSON.stringify(this.data)
    const target = this.options.indexPath
    await mkdir(dirname(target), { recursive: true })
    const temporary = `${target}.${process.pid}.tmp`
    try {
      await writeFile(temporary, json, 'utf8')
      await rename(temporary, target)
    } catch (error) {
      await unlink(temporary).catch(() => undefined)
      throw error
    }
  }

  /** 递归收集库根 AddonPackages 下的 .var。 */
  private async walkVars(root: string): Promise<string[]> {
    const base = join(root, 'AddonPackages')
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
    await walk(base)
    return out.sort()
  }

  /**
   * 列出含服饰但尚未索引（或索引过期）的 VAR。
   *
   * 只用 stat 判过期 + 只读中央目录判服饰（readZipEntries 不写清单缓存），
   * 避免首检为数千包触发清单缓存写盘 eviction 的 O(n²) 开销；限并发 8。
   */
  async prepareIndex(root: string): Promise<UnindexedClothingVar[]> {
    const data = await this.load()
    const files = await this.walkVars(root)
    const unindexed: UnindexedClothingVar[] = []
    const CONCURRENCY = 8
    for (let i = 0; i < files.length; i += CONCURRENCY) {
      const chunk = files.slice(i, i + CONCURRENCY)
      await Promise.all(
        chunk.map(async (filePath) => {
          let fileStat
          try {
            fileStat = await stat(filePath)
          } catch {
            return
          }
          const indexed = data.vars[filePath]
          if (
            indexed &&
            indexed.fileSize === fileStat.size &&
            indexed.fileMtimeMs === fileStat.mtimeMs
          ) {
            return
          }
          let entries
          try {
            entries = await readZipEntries(filePath)
          } catch {
            return // 坏包跳过，不阻塞索引流程
          }
          if (!hasClothing(entries.map((e) => ({ path: e.name })))) return
          unindexed.push({ varPath: filePath, fileName: basename(filePath) })
        })
      )
    }
    return unindexed.sort((a, b) => a.fileName.localeCompare(b.fileName))
  }

  /** 解析单个 VAR 的服饰条目并写入索引。 */
  async buildIndex(varPath: string): Promise<ClothingItem[]> {
    const data = await this.load()
    const manifest = await this.options.manifestCache.get(varPath)
    const previous = data.vars[varPath]
    const prevTags = new Map<string, string[]>()
    for (const item of previous?.items ?? []) prevTags.set(item.internalPath, item.userTags)

    const items: ClothingItem[] = extractClothingItems(manifest.entries).map((extracted) => ({
      varPath,
      internalPath: extracted.internalPath,
      category: extracted.category,
      name: extracted.name,
      creator: extracted.creator,
      gender: extracted.gender,
      builtinTags: [extracted.gender],
      userTags: prevTags.get(extracted.internalPath) ?? [],
      thumbnailPath: extracted.thumbnailPath
    }))

    data.vars[varPath] = {
      fileSize: manifest.fileSize,
      fileMtimeMs: manifest.fileMtimeMs,
      scannedAt: Date.now(),
      items
    }
    await this.persist()
    return items
  }

  async getMeta(): Promise<ClothingCacheMeta> {
    const data = await this.load()
    const vars = Object.values(data.vars)
    return {
      schemaVersion: SCHEMA_VERSION,
      scannedAt: vars.reduce((max, v) => Math.max(max, v.scannedAt), 0),
      total: vars.reduce((sum, v) => sum + v.items.length, 0),
      scannedVars: vars.length
    }
  }

  async getPage(request: ClothingPageRequest): Promise<ClothingPageResult> {
    const data = await this.load()
    const keyword = (request.keyword ?? '').trim().toLowerCase()
    const tag = (request.tag ?? '').trim()
    const gender = (request.gender ?? '').trim()
    const page = Math.max(1, request.page ?? 1)
    const pageSize = Math.min(100, Math.max(1, request.pageSize ?? 20))

    let items = Object.values(data.vars).flatMap((v) => v.items)
    if (keyword) {
      items = items.filter(
        (item) =>
          item.name.toLowerCase().includes(keyword) ||
          item.creator.toLowerCase().includes(keyword) ||
          item.internalPath.toLowerCase().includes(keyword) ||
          basename(item.varPath).toLowerCase().includes(keyword)
      )
    }
    if (tag) {
      items = items.filter(
        (item) => item.builtinTags.includes(tag) || item.userTags.includes(tag)
      )
    }
    if (gender) items = items.filter((item) => item.gender === gender)
    items = items.sort((a, b) => a.name.localeCompare(b.name))

    const total = items.length
    const start = (page - 1) * pageSize
    return { items: items.slice(start, start + pageSize), total, page, pageSize }
  }

  async updateTags(varPath: string, internalPath: string, userTags: string[]): Promise<boolean> {
    const data = await this.load()
    const entry = data.vars[varPath]
    const item = entry?.items.find((i) => i.internalPath === internalPath)
    if (!item) return false
    item.userTags = [...new Set(userTags.map((t) => t.trim()).filter(Boolean))]
    await this.persist()
    return true
  }

  async clear(): Promise<void> {
    this.data = emptyIndex()
    await this.persist()
  }

  /** 读取包内缩略图条目，返回 base64（超限返回 null）。 */
  async thumbnail(varPath: string, entryPath: string): Promise<{ base64: string; mime: string } | null> {
    const reader = await this.options.pool.acquire(varPath)
    try {
      const data = await reader.read(entryPath)
      if (data.byteLength > MAX_THUMB_BYTES) return null
      const mime = /\.png$/i.test(entryPath) ? 'image/png' : 'image/jpeg'
      return { base64: data.toString('base64'), mime }
    } finally {
      this.options.pool.release(reader)
    }
  }
}

let service: ClothingIndexService | null = null

export function configureClothingIndex(userDataDir: string): void {
  service ??= new ClothingIndexService({
    indexPath: join(userDataDir, 'clothing-index.json'),
    manifestCache: getVamManifestCache(),
    pool: zipPool
  })
}

export function getClothingIndexService(): ClothingIndexService {
  if (!service) throw new Error('服饰索引尚未初始化')
  return service
}