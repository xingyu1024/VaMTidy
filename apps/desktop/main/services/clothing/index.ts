import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type {
  ClothingCacheMeta,
  ClothingItem,
  ClothingPageRequest,
  ClothingPageResult,
  UnindexedClothingVar
} from '@vamtidy/contracts'
import {
  extractClothingItems,
  extractVamItems,
  hasClothing,
  listVamEntries,
  listVariantEntries,
  parseVamMetadata
} from '@vamtidy/vam-formats'
import { getVamManifestCache, readZipEntriesCached, zipPool } from '../vam-index'
import type { ManifestReaderPool, VarManifestCache } from '../vam-index/manifest-cache'

/**
 * 服饰索引服务。
 *
 * 索引**以 `.vam` 为条目粒度**，持久化到 userData/clothing-index.json。
 *
 * 粒度这一点被实测改过一次：最初按「物品目录」建索引，扫全库发现
 * **749 个目录含多份 `.vam`**（最多 69 份），按目录会把一整套鞋部件压成 1 条。
 * 现在每份 `.vam` 一条；只有连 `.vam` 都没有的纯贴图目录（109 个）回落到目录粒度。
 *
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
/** `.vam` 元数据实测 150–200 字节；给 64 KB 余量防止畸形文件拖库。 */
const MAX_VAM_BYTES = 64 * 1024
/** 每物品最多带多少变体进索引（实测最多 452 个，避免索引膨胀）。 */
const MAX_VARIANTS = 200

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
   * 只用 stat 判过期 + 读**缓存的**中央目录判服饰（`readZipEntriesCached`
   * 复用清单缓存，命中时不重新打开 zip）；限并发 8。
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
            entries = await readZipEntriesCached(filePath)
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

  /**
   * 解析服饰条目并写入索引。
   *
   * `varPath` 可以是单个路径或一批——批量时**只在最后 persist 一次**
   * （性能计划 P8）：原实现每处理完一个 VAR 就 `JSON.stringify` 全量索引再写盘，
   * 索引规模与服饰包数量线性相关，N 个包就是 N × 索引大小 的写盘量。
   */
  async buildIndex(varPath: string): Promise<ClothingItem[]>
  async buildIndex(varPaths: readonly string[]): Promise<ClothingItem[]>
  async buildIndex(input: string | readonly string[]): Promise<ClothingItem[]> {
    const paths = typeof input === 'string' ? [input] : input
    if (paths.length === 0) return []
    const data = await this.load()
    const out: ClothingItem[] = []

    for (const varPath of paths) {
      const manifest = await this.options.manifestCache.get(varPath)
      const previous = data.vars[varPath]
      const prevTags = new Map<string, string[]>()
      for (const item of previous?.items ?? []) prevTags.set(item.internalPath, item.userTags)

      // A7 / C-1：读包内 `.vam` 拿 uid + itemType。索引粒度就是 `.vam`，
      // 只有整包没有 `.vam` 时才回落目录粒度（实测 109 个纯贴图目录）。
      const vamByPath = await this.readVamMetadata(varPath, manifest.entries)
      const vamItems = extractVamItems(manifest.entries)

      const items: ClothingItem[] = []
      for (const extracted of vamItems) {
        const meta = vamByPath.get((extracted.vamPath ?? '').toLowerCase())
        // 性别以 `.vam` 的 itemType 为准（实测 105/7,341 个条目路径与 itemType 矛盾）
        const gender = meta?.gender ?? extracted.gender
        // 用户标签的键用 `.vam` 路径：同目录多件服饰各存各的标签
        const tagKey = extracted.vamPath ?? extracted.internalPath
        const variants = listVariantEntries(manifest.entries, tagKey)
        items.push({
          varPath,
          internalPath: extracted.internalPath,
          category: extracted.category,
          // 优先级：displayName → `.vam` 文件名 → 目录名
          name: meta?.displayName?.trim() || extracted.name,
          creator: meta?.creatorName?.trim() || extracted.creator,
          gender,
          builtinTags: [gender],
          userTags: prevTags.get(tagKey) ?? prevTags.get(extracted.internalPath) ?? [],
          ...(extracted.thumbnailPath ? { thumbnailPath: extracted.thumbnailPath } : {}),
          ...(meta ? { uid: meta.uid, uidKey: meta.uidKey, rawTags: meta.tags } : {}),
          ...(meta?.itemType ? { itemType: meta.itemType } : {}),
          ...(extracted.vamPath ? { vamPath: extracted.vamPath } : {}),
          ...(variants.length > 0 ? { variants: variants.slice(0, MAX_VARIANTS) } : {})
        })
      }

      // 没有任何 `.vam` 的目录（纯贴图覆盖包）退回目录粒度，否则整包消失
      if (vamItems.length === 0) {
        for (const extracted of extractClothingItems(manifest.entries)) {
          items.push({
            varPath,
            internalPath: extracted.internalPath,
            category: extracted.category,
            name: extracted.name,
            creator: extracted.creator,
            gender: extracted.gender,
            builtinTags: [extracted.gender],
            userTags: prevTags.get(extracted.internalPath) ?? [],
            ...(extracted.thumbnailPath ? { thumbnailPath: extracted.thumbnailPath } : {})
          })
        }
      }

      data.vars[varPath] = {
        fileSize: manifest.fileSize,
        fileMtimeMs: manifest.fileMtimeMs,
        scannedAt: Date.now(),
        items
      }
      out.push(...items)
    }

    await this.persist()
    return out
  }

  /**
   * 读包内所有 `.vam`，返回 `物品目录(小写) → 元数据`。
   *
   * 只读**元数据条目**（每个 `.vam` 实测 150–200 字节），不碰 `.vab` 网格。
   * 单个条目解析失败只跳过它，不中断整包——真实库里存在畸形 `.vaj`/`.vam`。
   */
  private async readVamMetadata(
    varPath: string,
    entries: { path: string }[]
  ): Promise<Map<string, NonNullable<ReturnType<typeof parseVamMetadata>>>> {
    const targets = listVamEntries(entries)
    // 键是 `.vam` 包内路径（小写）：同目录多份 `.vam` 各存各的
    const out = new Map<string, NonNullable<ReturnType<typeof parseVamMetadata>>>()
    if (targets.length === 0) return out

    const reader = await this.options.pool.acquire(varPath)
    try {
      for (const target of targets) {
        try {
          const text = await reader.readText(target.internalPath, MAX_VAM_BYTES)
          const meta = parseVamMetadata(text)
          if (meta) out.set(target.internalPath.toLowerCase(), meta)
        } catch {
          // 单个条目读不出：该物品退回目录粒度
        }
      }
    } finally {
      this.options.pool.release(reader)
    }
    return out
  }

  /**
   * 索引里出现过的所有身份（`uidKey`），供场景引用对撞。
   *
   * 只收 `.vam` 解析成功的条目：没有 uid 的目录（纯贴图覆盖包）无法被
   * 场景引用，混进去只会让匹配结果失真。
   */
  async knownUidKeys(): Promise<Set<string>> {
    const data = await this.load()
    const keys = new Set<string>()
    for (const entry of Object.values(data.vars)) {
      for (const item of entry.items) {
        if (item.uidKey) keys.add(item.uidKey)
      }
    }
    return keys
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