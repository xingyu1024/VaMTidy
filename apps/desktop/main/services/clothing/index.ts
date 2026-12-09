import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type {
  ClothingCacheMeta,
  ClothingInsights,
  ClothingItem,
  ClothingPageRequest,
  ClothingPageResult,
  ClothingScanCandidate,
  ClothingScanProgress,
  ClothingScanResult,
  ClothingVariantEntry,
  ClothingVariantPageRequest,
  ClothingVariantPageResult,
  ClothingVarSummary,
  UnindexedClothingVar
} from '@vamtidy/contracts'
import {
  extractClothingItems,
  extractVamItems,
  listVamEntries,
  listVariantEntries,
  parseVamMetadata
} from '@vamtidy/vam-formats'
import { getVamManifestCache, zipPool } from '../vam-index'
import type { ManifestReaderPool, VarManifestCache } from '../vam-index/manifest-cache'
import { forEachConcurrent } from '../../util/concurrency'
import { parsePresetClothingRefs } from './custom'
import { normalizeUserTags, readClothingPrefs, writeClothingPrefs } from './prefs'
import {
  aggregateByUid,
  buildInsights,
  buildPresetUsage,
  type PresetScanResult,
  type SizeInput
} from './insights'

/**
 * 服饰索引服务。
 *
 * 索引**以 `.vam` 为条目粒度**，持久化到 userData/clothing-index.json。
 *
 * 粒度这一点被实测改过一次：最初按「物品目录」建索引，扫全库发现
 * **749 个目录含多份 `.vam`**（最多 69 份），按目录会把一整套鞋部件压成 1 条。
 * 现在每份 `.vam` 一条；同包里没有 `.vam` 的目录（纯贴图覆盖/异常 `.vaj`）
 * 仍回落到目录粒度，否则混合包里的覆盖目录会消失（C-6）。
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

const SCHEMA_VERSION = 3 as const

interface IndexFile {
  schemaVersion: typeof SCHEMA_VERSION
  vars: Record<string, IndexedVar>
}
const MAX_THUMB_BYTES = 4 * 1024 * 1024
/** `.vam` 元数据实测 150–200 字节；给 64 KB 余量防止畸形文件拖库。 */
const MAX_VAM_BYTES = 64 * 1024
/** 每物品最多带多少变体进索引（实测最多 452 个；留余量 500，防畸形膨胀）。 */
const MAX_VARIANTS = 500
/** 本地服装预设实测 68 个、单文件很小；8 MB 足够且防畸形文件拖库。 */
const MAX_PRESET_BYTES = 8 * 1024 * 1024

function emptyIndex(): IndexFile {
  return { schemaVersion: SCHEMA_VERSION, vars: {} }
}

function isIndexFile(value: unknown): value is IndexFile {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<IndexFile>
  return candidate.schemaVersion === SCHEMA_VERSION && typeof candidate.vars === 'object'
}

/**
 * schema 1/2 迁移：旧索引没有变体 thumbnailPath（1/2）或 sizeBytes/textureOnly（1），
 * 但用户标签只存在这里。保留旧条目、把 size/mtime 置 -1 强制重建；
 * `buildIndex` 会按 internalPath 继承 userTags，重建完成后写回 schema 3。
 */
function migrateLegacyIndex(value: unknown): IndexFile | null {
  if (typeof value !== 'object' || value === null) return null
  const candidate = value as { schemaVersion?: unknown; vars?: unknown }
  if (
    (candidate.schemaVersion !== 1 && candidate.schemaVersion !== 2) ||
    typeof candidate.vars !== 'object'
  ) {
    return null
  }
  const vars: Record<string, IndexedVar> = {}
  for (const [path, entry] of Object.entries(candidate.vars as Record<string, unknown>)) {
    if (typeof entry !== 'object' || entry === null) continue
    const row = entry as Partial<IndexedVar>
    if (!Array.isArray(row.items)) continue
    vars[path] = {
      fileSize: -1,
      fileMtimeMs: -1,
      scannedAt: typeof row.scannedAt === 'number' ? row.scannedAt : 0,
      items: row.items as ClothingItem[]
    }
  }
  return { schemaVersion: SCHEMA_VERSION, vars }
}

/** 包内路径 → 小写目录前缀（含末尾斜杠）。 */
function folderPrefix(folder: string): string {
  return `${folder.replace(/\\/g, '/').toLowerCase()}/`
}

function stemKey(path: string): string {
  const name = path.replace(/\\/g, '/').split('/').pop() ?? path
  const dot = name.lastIndexOf('.')
  return (dot > 0 ? name.slice(0, dot) : name).toLowerCase()
}

/** 单件 `.vam` 的近似占用：单件目录算整个目录，多件目录只算主干及其变体。 */
function sizeForVam(
  entries: readonly { path: string; size: number }[],
  folder: string,
  vamPath: string,
  single: boolean
): number {
  const prefix = folderPrefix(folder)
  const stem = stemKey(vamPath)
  let total = 0
  for (const entry of entries) {
    const path = entry.path.replace(/\\/g, '/').toLowerCase()
    if (!path.startsWith(prefix)) continue
    if (single) {
      total += entry.size
      continue
    }
    const relative = path.slice(prefix.length)
    if (relative.startsWith(`${stem}.`) || relative.startsWith(`${stem}_`)) total += entry.size
  }
  return total
}

function sizeForFolder(
  entries: readonly { path: string; size: number }[],
  folder: string
): number {
  const prefix = folderPrefix(folder)
  return entries.reduce(
    (sum, entry) =>
      entry.path.replace(/\\/g, '/').toLowerCase().startsWith(prefix) ? sum + entry.size : sum,
    0
  )
}

function folderHasVaj(entries: readonly { path: string }[], folder: string): boolean {
  const prefix = folderPrefix(folder)
  return entries.some((entry) => {
    const path = entry.path.replace(/\\/g, '/').toLowerCase()
    return path.startsWith(prefix) && path.endsWith('.vaj')
  })
}

export class ClothingIndexService {
  private data: IndexFile | null = null
  /** 按库根缓存预设扫描；索引变化/清空时失效。 */
  private presetCache = new Map<string, PresetScanResult[]>()
  private insightsCache = new Map<string, ClothingInsights>()

  constructor(
    private readonly options: {
      indexPath: string
      manifestCache: VarManifestCache
      pool: ManifestReaderPool
    }
  ) {}

  /** 诊断用：索引写盘次数（scanBatch 应恒为 1）。 */
  get persists(): number {
    return this.persistCount
  }

  private persistCount = 0

  private async load(): Promise<IndexFile> {
    if (this.data) return this.data
    try {
      const parsed: unknown = JSON.parse(await readFile(this.options.indexPath, 'utf8'))
      this.data = isIndexFile(parsed) ? parsed : (migrateLegacyIndex(parsed) ?? emptyIndex())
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
      this.persistCount += 1
    } catch (error) {
      await unlink(temporary).catch(() => undefined)
      throw error
    }
  }

  /**
   * 列出索引缺失或已过期的服饰 VAR。
   *
   * 候选来自渲染层的 `basePackageTable`（`category/categoryList` 含 clothes），
   * 这里只比较已入库的 size+mtime，**不遍历磁盘、不打开 ZIP**。原版页面加载
   * 也只读缓存，扫描由「扫描全部服装」显式触发。
   */
  async prepareIndex(candidates: readonly ClothingScanCandidate[]): Promise<UnindexedClothingVar[]> {
    const data = await this.load()
    const unindexed: UnindexedClothingVar[] = []
    const seen = new Set<string>()
    for (const candidate of candidates) {
      const varPath = typeof candidate?.varPath === 'string' ? candidate.varPath : ''
      if (!varPath || seen.has(varPath)) continue
      seen.add(varPath)
      const indexed = data.vars[varPath]
      const size = typeof candidate.fileSize === 'number' ? candidate.fileSize : 0
      const mtime = typeof candidate.fileMtimeMs === 'number' ? candidate.fileMtimeMs : 0
      // 索引命中且 size+mtime 未变 → 跳过；候选缺 stat 时以索引已存在为准。
      if (indexed && (size <= 0 || mtime <= 0 || (indexed.fileSize === size && indexed.fileMtimeMs === mtime))) continue
      unindexed.push({ varPath, fileName: basename(varPath) })
    }
    return unindexed.sort((a, b) => a.fileName.localeCompare(b.fileName))
  }

  /**
   * 批量扫描服饰并**只写一次索引**。
   *
   * 原版 `scanAllClothing` 的形态：主进程内限并发（默认 3），全部扫完才
   * `setClothingCache`；扫描中每包 `persist` 会把 2 MB 索引重写上千遍。
   * 单包失败只记入 `failed`，不影响其余包。
   */
  async scanBatch(
    paths: readonly string[],
    gameRoot: string | undefined,
    onProgress?: (progress: ClothingScanProgress) => void,
    concurrency = 3
  ): Promise<ClothingScanResult> {
    const data = await this.load()
    const failures: ClothingScanResult['failed'] = []
    let done = 0
    let failed = 0
    if (paths.length > 0) {
      await forEachConcurrent(paths, concurrency, async (varPath) => {
        try {
          await this.buildVarItems(varPath, gameRoot, data)
        } catch (error) {
          failed += 1
          failures.push({
            path: varPath,
            message: error instanceof Error ? error.message : String(error)
          })
        } finally {
          done += 1
          onProgress?.({ done, total: paths.length, current: varPath, failed })
        }
      })
      this.invalidateDerived()
      await this.persist()
    }
    return { scanned: done - failed, failed: failures }
  }

  /**
   * 解析服饰条目并写入索引。
   *
   * `varPath` 可以是单个路径或一批——批量时**只在最后 persist 一次**
   * （性能计划 P8）：原实现每处理完一个 VAR 就 `JSON.stringify` 全量索引再写盘，
   * 索引规模与服饰包数量线性相关，N 个包就是 N × 索引大小 的写盘量。
   */
  async buildIndex(varPath: string, gameRoot?: string): Promise<ClothingItem[]>
  async buildIndex(varPaths: readonly string[], gameRoot?: string): Promise<ClothingItem[]>
  async buildIndex(input: string | readonly string[], gameRoot?: string): Promise<ClothingItem[]> {
    const paths = typeof input === 'string' ? [input] : input
    if (paths.length === 0) return []
    const data = await this.load()
    const out: ClothingItem[] = []
    for (const varPath of paths) out.push(...(await this.buildVarItems(varPath, gameRoot, data)))
    this.invalidateDerived()
    await this.persist()
    return out
  }

  /** 计算单个 VAR 的服饰条目并写入内存索引；不写盘（批量扫描只 persist 一次）。 */
  private async buildVarItems(
    varPath: string,
    gameRoot: string | undefined,
    data: IndexFile
  ): Promise<ClothingItem[]> {
    const manifest = await this.options.manifestCache.get(varPath)
    const previous = data.vars[varPath]
    const prevTags = new Map<string, string[]>()
    const prevReplace = new Map<string, boolean>()
    for (const item of previous?.items ?? []) {
      const key = item.vamPath ?? item.internalPath
      prevTags.set(key, item.userTags)
      prevReplace.set(key, item.replaceBuiltInTags === true)
    }

    // A7 / C-1：读包内 `.vam` 拿 uid + itemType。索引粒度就是 `.vam`；
    // 没有 `.vam` 的目录再回落目录粒度（纯贴图覆盖包/异常 `.vaj`）。
    const vamByPath = await this.readVamMetadata(varPath, manifest.entries)
    const vamItems = extractVamItems(manifest.entries)
    const vamCountByFolder = new Map<string, number>()
    for (const item of vamItems) {
      const key = item.internalPath.toLowerCase()
      vamCountByFolder.set(key, (vamCountByFolder.get(key) ?? 0) + 1)
    }

    const items: ClothingItem[] = []
    for (const extracted of vamItems) {
      const meta = vamByPath.get((extracted.vamPath ?? '').toLowerCase())
      // 性别以 `.vam` 的 itemType 为准（实测 105/7,341 个条目路径与 itemType 矛盾）
      const gender = meta?.gender ?? extracted.gender
      // 用户标签的键用 `.vam` 路径：同目录多件服饰各存各的标签
      const tagKey = extracted.vamPath ?? extracted.internalPath
      const prefs = extracted.vamPath && gameRoot
        ? await readClothingPrefs(gameRoot, extracted.vamPath)
        : null
      const variants = listVariantEntries(manifest.entries, tagKey)
      const userTags = prefs?.found
        ? prefs.userTags
        : prevTags.get(tagKey) ?? prevTags.get(extracted.internalPath) ?? []
      const replaceBuiltInTags = prefs?.found
        ? prefs.replaceBuiltInTags
        : prevReplace.get(tagKey) ?? prevReplace.get(extracted.internalPath) ?? false
      items.push({
        varPath,
        internalPath: extracted.internalPath,
        category: extracted.category,
        // 优先级：displayName → `.vam` 文件名 → 目录名
        name: meta?.displayName?.trim() || extracted.name,
        creator: meta?.creatorName?.trim() || extracted.creator,
        gender,
        builtinTags: [gender],
        userTags,
        ...(replaceBuiltInTags ? { replaceBuiltInTags: true } : {}),
        ...(extracted.thumbnailPath ? { thumbnailPath: extracted.thumbnailPath } : {}),
        ...(meta ? { uid: meta.uid, uidKey: meta.uidKey, rawTags: meta.tags } : {}),
        ...(meta?.itemType ? { itemType: meta.itemType } : {}),
        ...(extracted.vamPath ? { vamPath: extracted.vamPath } : {}),
        sizeBytes: sizeForVam(
          manifest.entries,
          extracted.internalPath,
          extracted.vamPath ?? '',
          (vamCountByFolder.get(extracted.internalPath.toLowerCase()) ?? 1) === 1
        ),
        ...(variants.length > 0 ? { variants: variants.slice(0, MAX_VARIANTS) } : {})
      })
    }

    // 没有 `.vam` 的目录退回目录粒度：纯贴图覆盖目录（textureOnly）和
    // 只有 `.vaj` 的异常目录都要保留。即使同包已有 `.vam`，混合包里的
    // 贴图覆盖目录也不能丢（C-6 实测 316 处）。
    const vamFolders = new Set(vamItems.map((item) => item.internalPath.toLowerCase()))
    for (const extracted of extractClothingItems(manifest.entries)) {
      if (vamFolders.has(extracted.internalPath.toLowerCase())) continue
      items.push({
        varPath,
        internalPath: extracted.internalPath,
        category: extracted.category,
        name: extracted.name,
        creator: extracted.creator,
        gender: extracted.gender,
        builtinTags: [extracted.gender],
        userTags: prevTags.get(extracted.internalPath) ?? [],
        ...(prevReplace.get(extracted.internalPath) ? { replaceBuiltInTags: true } : {}),
        ...(extracted.thumbnailPath ? { thumbnailPath: extracted.thumbnailPath } : {}),
        sizeBytes: sizeForFolder(manifest.entries, extracted.internalPath),
        textureOnly: !folderHasVaj(manifest.entries, extracted.internalPath)
      })
    }

    data.vars[varPath] = {
      fileSize: manifest.fileSize,
      fileMtimeMs: manifest.fileMtimeMs,
      scannedAt: Date.now(),
      items
    }
    return items
  }

  private invalidateDerived(): void {
    this.presetCache.clear()
    this.insightsCache.clear()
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
   * C-4/C-7：扫本地服装预设 `Custom/Atom/Person/Clothing/` 下所有 `.vap`。
   *
   * 预设根对象直接有 `storables`（没有场景的 `atoms` 层），复用
   * `parsePresetClothingRefs`。单文件读取失败只跳过该预设，不中断图。
   */
  private async scanPresets(root: string): Promise<PresetScanResult[]> {
    const cached = this.presetCache.get(root)
    if (cached) return cached
    const base = join(root, 'Custom', 'Atom', 'Person', 'Clothing')
    const files: string[] = []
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
        else if (entry.isFile() && entry.name.toLowerCase().endsWith('.vap')) files.push(full)
      }
    }
    await walk(base)
    const presets: PresetScanResult[] = []
    for (const file of files.sort()) {
      try {
        const info = await stat(file)
        if (!info.isFile() || info.size > MAX_PRESET_BYTES) continue
        const refs = parsePresetClothingRefs(await readFile(file, 'utf8'))
        presets.push({
          presetPath: file,
          presetName: basename(file).replace(/\.vap$/i, ''),
          refs
        })
      } catch {
        // 坏预设/权限不足：跳过，保留其余图
      }
    }
    this.presetCache.set(root, presets)
    return presets
  }

  private allItems(): ClothingItem[] {
    return Object.values(this.data?.vars ?? {}).flatMap((entry) => entry.items)
  }

  /**
   * C-5：读取已索引包的中央目录，按服装条目聚合体积。
   * 缓存只在索引变化时失效；分析页重复切标签不再重扫。
   */
  private async sizeInputs(): Promise<SizeInput[]> {
    const data = await this.load()
    const pathList = Object.keys(data.vars)
    const out: SizeInput[] = []
    const CONCURRENCY = 8
    for (let i = 0; i < pathList.length; i += CONCURRENCY) {
      const chunk = pathList.slice(i, i + CONCURRENCY)
      const rows = await Promise.all(
        chunk.map(async (varPath) => {
          try {
            const manifest = await this.options.manifestCache.get(varPath)
            return {
              varPath,
              fileName: basename(varPath),
              entries: manifest.entries.map((entry) => ({ path: entry.path, size: entry.size }))
            }
          } catch {
            return null
          }
        })
      )
      for (const row of rows) if (row) out.push(row)
    }
    return out
  }

  /** C-3…C-7 聚合入口；按库根缓存。 */
  async getInsights(root: string): Promise<ClothingInsights> {
    const cached = this.insightsCache.get(root)
    if (cached) return cached
    const presets = await this.scanPresets(root)
    const sizeInputs = await this.sizeInputs()
    const value = buildInsights(this.allItems(), presets, sizeInputs)
    this.insightsCache.set(root, value)
    return value
  }

  /** getPage 的 C-4 装饰：返回 uidKey → 预设引用数。 */
  private async usageByKey(root: string): Promise<Map<string, number>> {
    const presets = await this.scanPresets(root)
    return buildPresetUsage(this.allItems(), presets).usageByKey
  }

  /**
   * C-2：变体浏览。一个 `.vap` 一条，变体图缺失时由渲染层回退物品缩略图。
   */
  async getVariants(request: ClothingVariantPageRequest): Promise<ClothingVariantPageResult> {
    const keyword = (request.keyword ?? '').trim().toLowerCase()
    const gender = (request.gender ?? '').trim()
    const page = Math.max(1, request.page ?? 1)
    const pageSize = Math.min(100, Math.max(1, request.pageSize ?? 20))
    const variants: ClothingVariantEntry[] = []

    // 与「所有服饰」同口径：跨包重复 uid 先聚合，变体才不会重复列出（D-25）
    for (const item of aggregateByUid(this.allItems())) {
      if (item.textureOnly || !item.variants?.length) continue
      if (gender && item.gender !== gender) continue
      for (const variant of item.variants) {
        const fileName = basename(item.varPath)
        if (
          keyword &&
          !variant.name.toLowerCase().includes(keyword) &&
          !item.name.toLowerCase().includes(keyword) &&
          !item.internalPath.toLowerCase().includes(keyword) &&
          !(item.uid?.toLowerCase().includes(keyword) ?? false) &&
          !fileName.toLowerCase().includes(keyword)
        ) {
          continue
        }
        variants.push({
          variantPath: variant.internalPath,
          name: variant.name,
          varPath: item.varPath,
          itemInternalPath: item.internalPath,
          itemName: item.name,
          ...(item.uid ? { uid: item.uid } : {}),
          gender: item.gender,
          ...(variant.thumbnailPath ? { thumbnailPath: variant.thumbnailPath } : {}),
          ...(item.thumbnailPath ? { fallbackThumbnailPath: item.thumbnailPath } : {})
        })
      }
    }

    variants.sort(
      (a, b) => a.itemName.localeCompare(b.itemName) || a.name.localeCompare(b.name)
    )
    const total = variants.length
    const start = (page - 1) * pageSize
    return { variants: variants.slice(start, start + pageSize), total, page, pageSize }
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
    let total = 0
    let textureCount = 0
    for (const entry of vars) {
      for (const item of entry.items) {
        if (item.textureOnly) textureCount += 1
        else total += 1
      }
    }
    return {
      schemaVersion: SCHEMA_VERSION,
      scannedAt: vars.reduce((max, v) => Math.max(max, v.scannedAt), 0),
      total,
      scannedVars: vars.length,
      textureCount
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
    // C-6：纯贴图覆盖目录默认不进「服饰」列表，单独走材质替换标签。
    items = request.textureOnly
      ? items.filter((item) => item.textureOnly)
      : items.filter((item) => !item.textureOnly)
    if (keyword) {
      items = items.filter(
        (item) =>
          item.name.toLowerCase().includes(keyword) ||
          item.creator.toLowerCase().includes(keyword) ||
          item.internalPath.toLowerCase().includes(keyword) ||
          (item.uid?.toLowerCase().includes(keyword) ?? false) ||
          basename(item.varPath).toLowerCase().includes(keyword)
      )
    }
    if (tag) {
      items = items.filter(
        (item) =>
          (item.replaceBuiltInTags !== true && item.builtinTags.includes(tag)) ||
          item.userTags.includes(tag)
      )
    }
    if (gender) items = items.filter((item) => item.gender === gender)

    if (request.root) {
      const usage = await this.usageByKey(request.root)
      items = items.map((item) => ({
        ...item,
        usageCount: item.uidKey ? (usage.get(item.uidKey) ?? 0) : 0
      }))
      if (request.usage === 'used') items = items.filter((item) => (item.usageCount ?? 0) > 0)
      if (request.usage === 'unused') items = items.filter((item) => (item.usageCount ?? 0) === 0)
    }
    // D-25：跨包同一 uid 合并为一条（原版按 uid 聚合；同包多性别不合并）。
    items = aggregateByUid(items)
    items = items.sort((a, b) => a.name.localeCompare(b.name))

    const total = items.length
    const start = (page - 1) * pageSize
    const pageItems = items.slice(start, start + pageSize)
    return {
      items: pageItems,
      total,
      page,
      pageSize,
      varSummaries: this.summariesFor(pageItems)
    }
  }

  /**
   * 服饰设计 §4.2：当前页涉及的 VAR 的构成摘要。
   *
   * 只算当前页出现的包（≤100 个），不遍历整库——按 4k 包全量返回会让
   * 每次筛选的 IPC 响应多出几百 KB，而页面一次只渲染 20–100 条。
   */
  private summariesFor(items: readonly ClothingItem[]): Record<string, ClothingVarSummary> {
    const out: Record<string, ClothingVarSummary> = {}
    const wanted = new Set(items.map((item) => item.varPath))
    for (const varPath of wanted) {
      const entry = this.data?.vars[varPath]
      if (!entry) continue
      let clothing = 0
      let variants = 0
      let textures = 0
      let sizeBytes = 0
      for (const item of entry.items) {
        sizeBytes += item.sizeBytes ?? 0
        if (item.textureOnly) {
          textures += 1
          continue
        }
        clothing += 1
        variants += item.variants?.length ?? 0
      }
      out[varPath] = { clothing, variants, textures, sizeBytes }
    }
    return out
  }

  /**
   * 写 `.prefs` 旁车并同步索引字段。
   *
   * `varPath + internalPath` 用于在索引里定位条目；第二段优先接受 `.vam` 路径
   * （同目录多份 `.vam` 时目录路径不足以区分），也兼容旧的目录路径。
   * 实际写入的是 `<gameRoot>/Custom/Clothing/.../x.prefs`，与原版一致，
   * 不修改 VAR 包体。同一虚拟 `.vam` 路径可能被多个包版本共用，因此同步所有匹配条目。
   */
  async saveUserTags(
    gameRoot: string,
    varPath: string,
    internalPath: string,
    userTags: readonly string[],
    replaceBuiltInTags = false
  ): Promise<boolean> {
    const data = await this.load()
    const allItems = Object.values(data.vars).flatMap((entry) => entry.items)
    const target =
      allItems.find((item) => item.varPath === varPath && item.vamPath === internalPath) ??
      allItems.find((item) => item.varPath === varPath && item.internalPath === internalPath)
    if (!target?.vamPath) return false

    let prefsPath: string | null
    try {
      prefsPath = await writeClothingPrefs(
        gameRoot,
        target.vamPath,
        userTags,
        replaceBuiltInTags
      )
    } catch {
      return false
    }
    if (!prefsPath) return false

    const tags = normalizeUserTags(userTags)
    const replace = Boolean(replaceBuiltInTags)
    for (const item of allItems) {
      if (item.vamPath !== target.vamPath) continue
      item.userTags = [...tags]
      if (replace) item.replaceBuiltInTags = true
      else delete item.replaceBuiltInTags
    }
    this.insightsCache.clear()
    await this.persist()
    return true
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
    this.presetCache.clear()
    this.insightsCache.clear()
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