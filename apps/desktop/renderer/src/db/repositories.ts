import type { CommonFolder, VarPackageInfo } from '@vamtidy/contracts'
import { parseVarFileName } from '@vamtidy/vam-formats'
import { api } from '../api'
import { mapConcurrent } from '../utils/concurrency'
import { dependencyPackageBaseName, matchDependencyFiles } from '../utils/preset-dependencies'
import { joinRoot, normalizeWindowsPath, sameWindowsPath } from '../utils/path'

export { joinRoot }
import {
  getCollectionDatabase,
  getCommonDatabase,
  getDemandDatabase,
  getPackageDatabase,
  getPresetDatabase,
  type AddonLibraryRow,
  type BasePackageRow,
  type BasePresetRow,
  type CollectionGroupRow,
  type CollectionItemRow,
  type CollectionRow,
  type CommonFolderRow,
  type DemandGroupRow,
  type DemandPlanRow,
  type DemandUsingPlanRow,
  type PackageDependencyRow,
  type PackagePathRow,
  type GameDirectoryRow,
  type VarAnnotationRow
} from './schema'

/**
 * IndexedDB 数据访问层。结构照 1.2.2（见 `schema.ts`），这里只做读写与增量同步。
 *
 * 原则：页面不再自己拼内存数组——列表数据一律从库里查，否则 IDB 只是
 * 一份没人读的副本。
 */

const VAR_EXT = /\.var$/i
const infoFailureMessage = '无法读取包元数据'
const DEP_SESSION_CHUNK = 2000
const MTIME_CONCURRENCY = 8
const PARSE_CONCURRENCY = 8
/** 每批解析并提交的包数：批越小计数越早出现，批越大事务开销越少 */
const BATCH_SIZE = 200

export interface PackageRecord {
  fileName: string
  creator: string
  packageName: string
  version: string
  isLatest: boolean
  filePath: string
  size: number
  mtime: number
  contentTypes: string[]
  /** 展示类型（`looks`/`clothes`/`hair`/`scene`/`plugin`/`pose`/`assets`/`other`） */
  category: string
  /** 包内命中的全部类型（原版 `categoryList`，首项为主标签） */
  categoryList?: string[]
  parsingStatus: string
  dependenciesCount: number
  /** 原版列表「创建时间」列；取文件创建时间，拿不到时回落 mtime */
  createTime: number
  /** 被多少个已入库预设引用（原版「被需要」列） */
  requiredBy: number
}

export interface LibrarySyncSummary {
  total: number
  added: number
  updated: number
  removed: number
  /** 包内 meta.json 读不出来（坏包），行仍保留、标 Failed */
  failed: number
  /** mtime 未变、本次跳过解析 */
  skipped: number
}

export interface LibrarySyncProgress {
  done: number
  total: number
  current: string
}

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function baseNameOf(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean)
  return parts[parts.length - 1] ?? path
}

export function stemOf(fileName: string): string {
  return fileName.replace(VAR_EXT, '')
}

// ── 库目录 + 常用文件夹（CommonDatabase v1） ────────────────────────

/**
 * 把库根镜像进 `gameDirectoryTable`。
 *
 * 主进程仍是路径守卫的唯一来源（不变量 4）；IDB 侧保持与 1.2.2 同表同字段，
 * 让「库目录」页与常用文件夹有真正的数据表，而不是再拼一个内存对象。
 */
export async function syncGameDirectories(roots: readonly string[]): Promise<GameDirectoryRow[]> {
  const db = getCommonDatabase()
  const existing = await db.gameDirectoryTable.toArray()
  const rows: GameDirectoryRow[] = []
  for (const root of roots) {
    const prev = existing.find((row) => sameWindowsPath(row.gamePath, root))
    let isNtfs = prev?.isNTFS ?? false
    let isValid = false
    try {
      isNtfs = (await api.system.checkNtfs(root)) as boolean
      isValid = (await api.fs.exists(root)) as boolean
    } catch {
      // 探测失败保留上一个已知值
    }
    rows.push({
      id: prev?.id ?? newId(),
      // 开始页「管理游戏本体」里改过的命名与 VaM.exe 路径要跨同步保留
      name: prev?.name ?? baseNameOf(root),
      gamePath: root,
      vamPath: prev?.vamPath ?? joinRoot(root, 'VaM.exe'),
      addonPath: joinRoot(root, 'AddonPackages'),
      isValid,
      isTransfer: prev?.isTransfer ?? false,
      isNTFS: isNtfs
    })
  }
  await db.transaction('rw', db.gameDirectoryTable, async () => {
    for (const row of rows) await db.gameDirectoryTable.put(row)
    const keep = new Set(rows.map((row) => row.id))
    for (const row of existing) if (!keep.has(row.id)) await db.gameDirectoryTable.delete(row.id)
  })
  return rows
}

/** 读取某个库根对应的游戏本体行（开始页启动目标与命名）。 */
export async function loadGameDirectory(root: string): Promise<GameDirectoryRow | undefined> {
  const rows = await getCommonDatabase().gameDirectoryTable.toArray()
  return rows.find((row) => sameWindowsPath(row.gamePath, root))
}

/** 写入一条游戏本体行（开始页「管理游戏本体」的新增/编辑）。 */
export async function saveGameDirectory(row: GameDirectoryRow): Promise<void> {
  await getCommonDatabase().gameDirectoryTable.put(row)
}

/** 删除一条游戏本体行（按库根匹配，避免渲染层拼 id）。 */
export async function deleteGameDirectory(gamePath: string): Promise<void> {
  const db = getCommonDatabase()
  const rows = await db.gameDirectoryTable.toArray()
  const row = rows.find((item) => sameWindowsPath(item.gamePath, gamePath))
  if (row) await db.gameDirectoryTable.delete(row.id)
}

/**
 * 库根在 `gameDirectoryTable` 里的行 id（常用文件夹的 `game_id` 外键）。
 *
 * 没有就用 `syncGameDirectories` 建一行——否则常用文件夹会挂在一个随时会变的
 * 兜底 id 上，切库后查不到。主进程的库根列表仍是唯一入口。
 */
async function gameIdOf(root: string): Promise<string> {
  const rows = await getCommonDatabase().gameDirectoryTable.toArray()
  const found = rows.find((row) => sameWindowsPath(row.gamePath, root))
  if (found) return found.id
  const created = await syncGameDirectories([...rows.map((row) => row.gamePath), root])
  return created[created.length - 1].id
}

export async function loadCommonFolders(root: string): Promise<CommonFolder[]> {
  const db = getCommonDatabase()
  const rows = await db.commonFolderTable
    .where('game_id')
    .equals(await gameIdOf(root))
    .toArray()
  return rows
    .sort((a, b) => a.created_at - b.created_at)
    .map((row) => ({ id: row.id, label: row.name, path: row.path }))
}

export async function saveCommonFolders(
  root: string,
  folders: readonly CommonFolder[]
): Promise<void> {
  const db = getCommonDatabase()
  const gameId = await gameIdOf(root)
  const existing = await db.commonFolderTable.where('game_id').equals(gameId).toArray()
  const createdAt = new Map(existing.map((row) => [row.id, row.created_at]))
  const rows: CommonFolderRow[] = folders.map((folder) => ({
    id: folder.id,
    name: folder.label,
    path: folder.path,
    game_id: gameId,
    created_at: createdAt.get(folder.id) ?? Date.now()
  }))
  await db.transaction('rw', db.commonFolderTable, async () => {
    for (const row of rows) await db.commonFolderTable.put(row)
    const keep = new Set(rows.map((row) => row.id))
    for (const row of existing) if (!keep.has(row.id)) await db.commonFolderTable.delete(row.id)
  })
}

// ── VAR 元数据索引（PackageDatabase v5） ────────────────────────────

/**
 * `var.parse` 的返回值。
 *
 * preload 已声明 `VarPackageInfo | null`，所以这里不再逐字段手工校验——
 * 但**坏包仍会返回 null**，必须显式处理（否则一行 `Failed` 会丢元数据）。
 */
interface ParsedVar {
  creator: string
  packageName: string
  version: string
  isLatest: boolean
  size: number
  contentTypes: string[]
  /** 展示类型（`looks`/`clothes`/…），由主进程按包内条目路径判定 */
  category?: string
  /** 包内命中的全部类型（原版 `categoryList`） */
  categoryList?: string[]
  /** 包内 meta.json 条目的 zip 时间（原版「创建时间」列） */
  createTime?: number
}

function toParsedVar(info: VarPackageInfo | null): ParsedVar | null {
  if (!info) return null
  return {
    creator: info.creator ?? '',
    packageName: info.packageName ?? '',
    version: info.version || '0',
    isLatest: Boolean(info.isLatest),
    size: Number.isFinite(info.size) ? info.size : 0,
    contentTypes: Array.isArray(info.contentTypes) ? info.contentTypes : [],
    ...(typeof info.category === 'string' ? { category: info.category } : {}),
    ...(Array.isArray(info.categoryList) && info.categoryList.length > 0
      ? { categoryList: info.categoryList }
      : {}),
    ...(typeof info.createTime === 'number' && info.createTime > 0
      ? { createTime: info.createTime }
      : {})
  }
}

/** 依赖清单：复用主进程既有依赖会话，不新增通道。 */
async function fetchDependencies(paths: readonly string[]): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>()
  for (let offset = 0; offset < paths.length; offset += DEP_SESSION_CHUNK) {
    const chunk = paths.slice(offset, offset + DEP_SESSION_CHUNK)
    let sessionId = ''
    try {
      const begun = await api.capsule.presetDepsBegin([...chunk])
      sessionId = begun?.sessionId ?? ''
      if (!sessionId) throw new Error('依赖会话未建立')
      await mapConcurrent(chunk, PARSE_CONCURRENCY, async (filePath) => {
        try {
          const parsed = await api.capsule.presetDepsGet(sessionId, filePath)
          result.set(filePath, parsed?.dependencies ?? [])
        } catch {
          result.set(filePath, [])
        }
      })
    } catch {
      // 会话建立失败（依赖模式 off / 超限）时留空，不阻塞列表
      for (const filePath of chunk) if (!result.has(filePath)) result.set(filePath, [])
    } finally {
      if (sessionId) await api.capsule.presetDepsEnd(sessionId).catch(() => undefined)
    }
  }
  return result
}

export interface LibraryScanLog {
  status: 'success' | 'skip' | 'error'
  filename: string
  message: string
}

export interface SyncOptions {
  /** 强制重新解析全部包（忽略 mtime 命中） */
  force?: boolean
  signal?: AbortSignal
  /** 批次边界等待：暂停时由调用方持有，恢复/取消后 resolve。 */
  pause?: () => Promise<void>
  /** 逐包解析日志（详情弹窗消费）；不带日志时零额外分配。 */
  onLog?: (entry: LibraryScanLog) => void
  /**
   * 是否在本次同步里顺带解析依赖（默认 false）。
   *
   * 性能计划 P2：依赖解析原本串行嵌在每批 200 个包的提交之前——每批都必须
   * 先等依赖会话返回才轮到 `var.parse` 与提交，于是首屏 `Database: N` 迟迟
   * 涨不上去。现在默认先只写 `basePackageTable`（`dependenciesCount` 记 0），
   * 让列表尽快可用；依赖由 `syncDependencies()` 在后台补齐。
   */
  withDependencies?: boolean
}

/** 依赖解析结果：包路径 → 依赖清单。 */
export type DependencyMap = Map<string, string[]>

/**
 * 增量同步一个库根的 VAR 索引。
 *
 * 与原版一致：
 * - 解析失败**不丢行**，写 `parsingStatus: 'Failed'`（列表照常显示文件名）；
 * - 磁盘上已消失的包连同 `packagePathTable` / `packageDependencyTable` 一并删除；
 * - 依赖写 `packageDependencyTable`，条数写 `dependenciesCount`。
 *
 * 增量判定只看 mtime（一次 IPC），未变化的包不重新解析。
 *
 * **两阶段（性能计划 P2）**：默认调用只走第一阶段（写包行，依赖计数记 0），
 * 让状态条与列表尽快完整；第二阶段 `syncDependencies()` 单独跑，失败不影响列表。
 * 只有显式传 `withDependencies: true` 才在同一次调用里连依赖一起做（供测试与
 * 「一键重建」使用）。
 */
export async function syncPackageLibrary(
  root: string,
  options: SyncOptions = {},
  onProgress?: (progress: LibrarySyncProgress) => void
): Promise<LibrarySyncSummary> {
  const db = getPackageDatabase()
  const addonDir = joinRoot(root, 'AddonPackages')
  const summary: LibrarySyncSummary = {
    total: 0,
    added: 0,
    updated: 0,
    removed: 0,
    failed: 0,
    skipped: 0
  }
  if (!((await api.fs.exists(addonDir)) as boolean)) return summary
  await options.pause?.()
  if (options.signal?.aborted) return summary

  const files = ((await api.fs.getAllFiles(addonDir, ['.var'])) as string[]).filter((file) =>
    VAR_EXT.test(file)
  )
  summary.total = files.length

  const [pathRows, baseRows] = await Promise.all([
    db.packagePathTable.toArray(),
    db.basePackageTable.toArray()
  ])
  const baseByPath = new Map(
    baseRows.filter((row) => row.filepath).map((row) => [row.filepath.toLowerCase(), row])
  )

  const mtimes = new Map<string, number>()
  let read = 0
  await mapConcurrent(files, MTIME_CONCURRENCY, async (filePath) => {
    await options.pause?.()
    if (options.signal?.aborted) return
    try {
      mtimes.set(filePath, (await api.fs.mtime(filePath)) as number)
    } catch {
      mtimes.set(filePath, 0)
    }
    read += 1
    onProgress?.({ done: read, total: files.length, current: filePath })
  })

  const changed = files.filter((filePath) => {
    if (options.force) return true
    const prev = baseByPath.get(filePath.toLowerCase())
    // `metaTimeZip` 缺失 = 旧索引（创建时间取的是文件 mtime）：升级后重解析一次以拿到 zip 时间
    return !prev || prev.mtime !== mtimes.get(filePath) || prev.metaTimeZip !== true
  })
  summary.skipped = files.length - changed.length
  summary.updated = changed.filter((filePath) => baseByPath.has(filePath.toLowerCase())).length
  summary.added = changed.length - summary.updated

  await options.pause?.()
  if (options.signal?.aborted) return summary

  if (options.onLog) {
    const changedSet = new Set(changed)
    for (const filePath of files) {
      if (!changedSet.has(filePath)) {
        options.onLog({ status: 'skip', filename: baseNameOf(filePath), message: '' })
      }
    }
  }

  // 磁盘上已消失的包先删，避免中途失败留下「库里有、磁盘没有」的行
  const onDisk = new Set(files.map((filePath) => filePath.toLowerCase()))
  const stalePathRows = pathRows.filter((row) => !onDisk.has(row.filepath.toLowerCase()))
  const staleBaseRows = baseRows.filter(
    (row) => row.filepath && !onDisk.has(row.filepath.toLowerCase())
  )
  summary.removed = staleBaseRows.length
  await db.transaction(
    'rw',
    db.basePackageTable,
    db.packagePathTable,
    db.packageDependencyTable,
    db.addonLibraryTable,
    async () => {
      const existingAddon = await db.addonLibraryTable.toArray()
      for (const row of existingAddon)
        if (row.id !== root) await db.addonLibraryTable.delete(row.id)
      await db.addonLibraryTable.put({
        id: root,
        name: baseNameOf(root),
        path: addonDir,
        isValid: true,
        gameId: root
      })
      if (stalePathRows.length > 0) {
        await db.packagePathTable.bulkDelete(stalePathRows.map((row) => row.filepath))
      }
      const staleIds = staleBaseRows
        .map((row) => row.id)
        .filter((id): id is number => typeof id === 'number')
      if (staleIds.length > 0) await db.basePackageTable.bulkDelete(staleIds)
      const staleNames = [...new Set(stalePathRows.map((row) => row.filename))]
      for (const filename of staleNames) {
        await db.packageDependencyTable.where('filename').equals(filename).delete()
      }
    }
  )

  /**
   * 分批解析 + 分批提交。
   *
   * 原实现把 4000+ 个包全解析完才开一个事务，于是 `Database: N` 在几分钟内
   * 一直是 0，看起来像「没在索引」。1.2.2 的做法是边扫边写、状态条实时推进，
   * 这里同样按 BATCH_SIZE 提交，每批结束就刷新计数。
   */
  const withDependencies = options.withDependencies === true

  for (let offset = 0; offset < changed.length; offset += BATCH_SIZE) {
    await options.pause?.()
    if (options.signal?.aborted) break
    const batch = changed.slice(offset, offset + BATCH_SIZE)
    // 第一阶段默认不解析依赖：省掉每批串行的会话往返（P2）
    const dependencies: DependencyMap = withDependencies
      ? await fetchDependencies(batch)
      : new Map()
    const packages: BasePackageRow[] = []
    const paths: PackagePathRow[] = []
    const deps: PackageDependencyRow[] = []

    await mapConcurrent(batch, PARSE_CONCURRENCY, async (filePath) => {
      const fileName = baseNameOf(filePath)
      const prev = baseByPath.get(filePath.toLowerCase()) ?? null
      const parsed = parseVarFileName(filePath)
      let author = parsed?.creator ?? ''
      let packageName = parsed?.packageName ?? ''
      let version = parsed?.version ?? '0'
      let isLatest = parsed?.isLatest ?? false
      let size = prev?.filesize ?? 0
      let contentTypes = prev?.categoryList ?? []
      let category = prev?.category ?? contentTypes[0] ?? 'Unknown'
      let categoryTypes = prev?.categoryTypes ?? prev?.categoryList ?? []
      let createTime = prev?.metaCreateTime ?? mtimes.get(filePath) ?? Date.now()
      /** 主进程是否给出了 zip 条目时间；没有就不打 `metaTimeZip` 标记，下次同步继续重试 */
      let createTimeFromZip = false
      let status = 'Failed'
      let logMessage = ''
      try {
        const info = toParsedVar(await api.var.parse(filePath))
        if (info) {
          author = info.creator
          packageName = info.packageName
          version = info.version
          isLatest = info.isLatest
          size = info.size
          contentTypes = info.contentTypes
          // 原版列表的类型标签由包内条目路径判定（主进程 `var.parse` 已算好）
          category = info.category ?? contentTypes[0] ?? 'Unknown'
          if (info.categoryList) categoryTypes = info.categoryList
          if (info.createTime && info.createTime > 0) {
            createTime = info.createTime
            createTimeFromZip = true
          }
          status = 'Normal'
        }
      } catch (error) {
        // 坏包：保留行并标 Failed，与原始列表行为一致
        logMessage = error instanceof Error ? error.message : String(error)
      }
      if (status === 'Failed') {
        summary.failed += 1
        if (!logMessage) logMessage = infoFailureMessage
      }
      options.onLog?.({
        status: status === 'Failed' ? 'error' : 'success',
        filename: fileName,
        message: logMessage
      })
      const filename = stemOf(fileName)
      packages.push({
        id: prev?.id,
        fileHash: prev?.fileHash ?? null,
        filename,
        author,
        packageName,
        version,
        category,
        categoryList: contentTypes,
        // 原版 `categoryList` 语义是「类型集合」；本仓历史字段存的是 contentList，
        // 单独落 `categoryTypes` 避免污染「内容类型」筛选
        ...(categoryTypes.length > 0 ? { categoryTypes } : {}),
        // 第一阶段不解析依赖时沿用上次的值，避免把已有计数清成 0
        dependenciesCount: withDependencies
          ? (dependencies.get(filePath) ?? []).length
          : (prev?.dependenciesCount ?? 0),
        filesize: size,
        parsingStatus: status,
        metaCreateTime: createTime,
        // 标记：创建时间已按 zip 条目写入（失败包保留旧值且不标记，下次继续重试）
        ...(createTimeFromZip ? { metaTimeZip: true } : {}),
        thumbnailPath: prev?.thumbnailPath ?? null,
        filepath: filePath,
        gameRoot: root,
        isLatest,
        mtime: mtimes.get(filePath) ?? 0
      })
      paths.push({ filepath: filePath, filename, fileHash: prev?.fileHash ?? null, addonId: root })
      for (const dependency of dependencies.get(filePath) ?? []) {
        deps.push({ id: `${filename}::${dependency}`, filename, dependency })
      }
    })

    await db.transaction(
      'rw',
      db.basePackageTable,
      db.packagePathTable,
      db.packageDependencyTable,
      async () => {
        await db.basePackageTable.bulkPut(packages)
        await db.packagePathTable.bulkPut(paths)
        if (deps.length > 0) {
          const names = [...new Set(deps.map((row) => row.filename))]
          for (const filename of names) {
            await db.packageDependencyTable.where('filename').equals(filename).delete()
          }
          await db.packageDependencyTable.bulkPut(deps)
        }
      }
    )

    onProgress?.({
      done: Math.min(offset + batch.length, changed.length),
      total: changed.length,
      current: batch[batch.length - 1] ?? ''
    })
  }

  return summary
}

export interface DependencySyncProgress {
  done: number
  total: number
  current: string
}

/**
 * 第二阶段：只补依赖（性能计划 P2）。
 *
 * 与 `syncPackageLibrary` 解耦的理由：依赖要走 `capsule.presetDepsBegin/Get`
 * 会话，单包约 0.9 ms，且**必须串行等会话返回**；把它塞在每批提交之前会让
 * 首屏列表晚几分钟才完整。这里单独跑，失败只影响 `dependenciesCount`。
 *
 * 只处理 `basePackageTable` 里 `dependenciesCount === 0` 的包——已经被填过的
 * 不重复解析；`force` 时全量重来。
 *
 * @returns 更新了依赖条数的包数量
 */
export async function syncDependencies(
  root: string,
  options: { force?: boolean; signal?: AbortSignal; pause?: () => Promise<void> } = {},
  onProgress?: (progress: DependencySyncProgress) => void
): Promise<number> {
  const db = getPackageDatabase()
  const rows = await db.basePackageTable.toArray()
  const prefix = `${root.replace(/\//g, '\\').toLowerCase()}\\`
  const targets = rows
    .filter((row) => row.filepath && row.filepath.toLowerCase().startsWith(prefix))
    .filter((row) => options.force || row.dependenciesCount === 0)
  if (targets.length === 0) return 0

  let updated = 0
  for (let offset = 0; offset < targets.length; offset += BATCH_SIZE) {
    await options.pause?.()
    if (options.signal?.aborted) break
    const batch = targets.slice(offset, offset + BATCH_SIZE)
    const paths = batch.map((row) => row.filepath)
    const dependencies = await fetchDependencies(paths)

    // basePackageTable 的自增主键已知，按主键批量改依赖计数
    const byPath = new Map(batch.map((row) => [row.filepath, row]))
    const deps: PackageDependencyRow[] = []
    const updates: { id: number; count: number }[] = []
    for (const [filePath, list] of dependencies) {
      const row = byPath.get(filePath)
      if (!row || typeof row.id !== 'number') continue
      updates.push({ id: row.id, count: list.length })
      for (const dependency of list) {
        deps.push({ id: `${row.filename}::${dependency}`, filename: row.filename, dependency })
      }
    }

    await db.transaction('rw', db.basePackageTable, db.packageDependencyTable, async () => {
      for (const update of updates) {
        await db.basePackageTable.update(update.id, { dependenciesCount: update.count })
      }
      if (deps.length > 0) {
        const names = [...new Set(deps.map((row) => row.filename))]
        for (const filename of names) {
          await db.packageDependencyTable.where('filename').equals(filename).delete()
        }
        await db.packageDependencyTable.bulkPut(deps)
      }
    })

    updated += updates.length
    onProgress?.({
      done: Math.min(offset + batch.length, targets.length),
      total: targets.length,
      current: batch[batch.length - 1]?.filepath ?? ''
    })
  }
  return updated
}

/** 查询索引（按库根过滤）。`filepath` / `gameRoot` 不在 schema 索引内，内存过滤。 */
export async function queryPackages(root?: RootSelector): Promise<PackageRecord[]> {
  const db = getPackageDatabase()
  // 原版「被需要」列：被多少个已入库预设引用。预设的 dependencies 存在
  // PresetDatabase.basePresetTable.dependencies，这里按依赖串的包名主干匹配。
  const [rows, dependencyRows] = await Promise.all([
    db.basePackageTable.toArray(),
    queryPresetDependencyNames(root)
  ])
  const prefixes = rootPrefixes(root)
  const requiredBy = new Map<string, number>()
  for (const name of dependencyRows) {
    const stem = name.toLowerCase()
    requiredBy.set(stem, (requiredBy.get(stem) ?? 0) + 1)
  }
  return rows
    .filter(
      (row) =>
        prefixes.length === 0 ||
        prefixes.some((prefix) => row.filepath.toLowerCase().startsWith(prefix))
    )
    .sort((a, b) => a.filename.localeCompare(b.filename))
    .map((row) => ({
      fileName: `${row.filename}.var`,
      creator: row.author,
      packageName: row.packageName,
      version: row.version,
      isLatest: row.isLatest,
      filePath: row.filepath,
      size: row.filesize,
      mtime: row.mtime,
      contentTypes: row.categoryList,
      category: row.category,
      ...(row.categoryTypes && row.categoryTypes.length > 0
        ? { categoryList: row.categoryTypes }
        : {}),
      parsingStatus: row.parsingStatus,
      dependenciesCount: row.dependenciesCount,
      createTime: row.metaCreateTime,
      requiredBy: requiredBy.get(row.filename.toLowerCase()) ?? 0
    }))
}

/**
 * 服饰扫描候选：类型含 clothes 的包 + 尚未解析/解析失败的包。
 *
 * 与原版 `shouldScanVarForClothing` 同口径：拿 `packagePathTable` 的路径与
 * `basePackageTable` 比对——没有元数据行、`parsingStatus !== 'Normal'`，或
 * `category` / `categoryList` 含 `clothes` 的包才需要打开。不遍历磁盘、不读 ZIP。
 */
export async function queryClothingScanCandidates(
  root: string
): Promise<{ varPath: string; fileSize: number; fileMtimeMs: number }[]> {
  const db = getPackageDatabase()
  const [pathRows, baseRows] = await Promise.all([
    db.packagePathTable.toArray(),
    db.basePackageTable.toArray()
  ])
  const baseByPath = new Map(
    baseRows.filter((row) => row.filepath).map((row) => [row.filepath.toLowerCase(), row])
  )
  // `filepath` 不在 schema 索引内，内存过滤（与 queryPackages 同口径）。
  const prefix = `${normalizeWindowsPath(root).toLowerCase()}\\`
  const out: { varPath: string; fileSize: number; fileMtimeMs: number }[] = []
  const seen = new Set<string>()
  for (const row of pathRows) {
    const varPath = row.filepath
    if (!varPath || seen.has(varPath.toLowerCase())) continue
    if (!varPath.toLowerCase().startsWith(prefix)) continue
    seen.add(varPath.toLowerCase())
    const base = baseByPath.get(varPath.toLowerCase())
    if (base && base.parsingStatus === 'Normal' && !isClothingPackage(base)) continue
    out.push({
      varPath,
      fileSize: base?.filesize ?? 0,
      fileMtimeMs: base?.mtime ?? 0
    })
  }
  return out
}

/**
 * 类型标签含 clothes（原版 `categoryList` 语义）。
 *
 * 场景包也可能带服饰条目：`resolveVarCategories` 会同时返回 `scene` 与
 * `clothes`，所以这里查整个 `categoryTypes`，不是只看主标签。
 */
function isClothingPackage(row: BasePackageRow): boolean {
  return [row.category, ...(row.categoryTypes ?? []), ...row.categoryList].some(
    (type) => typeof type === 'string' && type.toLowerCase() === 'clothes'
  )
}

/** 查询范围：单个库根、多个库根或全部（省略）。 */
export type RootSelector = string | readonly string[] | undefined

function selectedRoots(root: RootSelector): string[] {
  if (!root) return []
  return (Array.isArray(root) ? root : [root]).filter(
    (value): value is string => typeof value === 'string' && value.length > 0
  )
}

function rootPrefixes(root: RootSelector): string[] {
  return selectedRoots(root).map((value) => `${value.replace(/\//g, '\\').toLowerCase()}\\`)
}

/**
 * 所有已入库预设声明的依赖包名（小写、不含版本后缀）。
 *
 * 原版「被需要」列数的是「多少个预设用到这个包」；这里返回的是
 * **每个预设的每条依赖展开后的清单**，调用方按包名计次即可。
 */
async function queryPresetDependencyNames(root?: RootSelector): Promise<string[]> {
  const roots = selectedRoots(root)
  const rootSet = roots.length > 0 ? new Set(roots) : null
  try {
    const presets = await getPresetDatabase().basePresetTable.toArray()
    const out: string[] = []
    for (const preset of presets) {
      if (rootSet && preset.gameId && !rootSet.has(preset.gameId)) continue
      for (const dependency of preset.dependencies ?? []) {
        out.push(dependencyPackageBaseName(dependency))
      }
    }
    return out
  } catch {
    return []
  }
}

/**
 * 查询若干 VAR 的依赖名单（用于「导出时带上依赖」）。
 *
 * `packageDependencyTable.filename` 与 `basePackageTable.filename` 同形（不含
 * `.var`），所以调用方传 `fileName` 时先经 `stemOf` 去掉扩展名。没有依赖记录的
 * 包不会出现在 Map 里，与「依赖模式关闭」一致。
 */
export async function queryPackageDependencies(
  fileNames: readonly string[]
): Promise<Map<string, string[]>> {
  const stems = [...new Set(fileNames.map(stemOf))]
  const out = new Map<string, string[]>()
  if (stems.length === 0) return out
  const rows = await getPackageDatabase()
    .packageDependencyTable.where('filename')
    .anyOf(stems)
    .toArray()
  for (const row of rows) {
    const list = out.get(row.filename) ?? []
    list.push(row.dependency)
    out.set(row.filename, list)
  }
  return out
}

/** 哪些包依赖 `fileName`（抽屉「被谁需要」）：按依赖串的包名主干反查 `packageDependencyTable`。 */
export async function queryDependentsOf(fileName: string): Promise<string[]> {
  const stem = stemOf(fileName)
  const rows = await getPackageDatabase()
    .packageDependencyTable.filter((row) => stemOf(row.dependency) === stem)
    .toArray()
  return [...new Set(rows.map((row) => row.filename))].sort((a, b) => a.localeCompare(b))
}

// ── 清理页标签查询（alignment-plan A4） ──────────────────────────────

export interface OldVersionRow extends PackageRecord {
  /**
   * 被需要数量（原版「被需要数量」）：依赖此版本的包数。
   * 最新版还会统计对同包旧版的依赖（`creator.package.latest` / 旧版本号）。
   */
  dependentCount: number
}

export interface OldVersionGroup {
  /** `creator.packageName`，保持数据库原始大小写 */
  key: string
  creator: string
  packageName: string
  /** 同包的全部版本（含最新版），按 filename 字典序，与原版列表一致 */
  versions: OldVersionRow[]
}

/**
 * 整理旧版本包：同一 `creator.packageName` 的全部版本 + 每个版本的「被需要数量」。
 *
 * 原版 1.2.2 的列表不是「只列旧版」：所有版本都在列表里，勾选后才进入
 * 「准备删除」。因此这里不再预先剔除最新版。
 *
 * 被需要数量的口径与原版 `getDependentsFromMemory` 一致：
 * - 精确依赖：`dependency === creator.package.version`；
 * - 最新版额外合并 `dependencyPrefixMap`：`creator.package.` 开头的全部依赖
 *   （`.latest`、旧版本号都算），因为 VaM 的依赖可以指向包名而不是精确版本。
 *
 * `sourceRoot` 是原版「被需要来源」：只统计这些库目录里的包发出的依赖。
 */
export async function findOldVersionGroups(
  root?: RootSelector,
  sourceRoot?: RootSelector
): Promise<OldVersionGroup[]> {
  const db = getPackageDatabase()
  const [rows, allRows, dependencyRows, sourceRows] = await Promise.all([
    queryPackages(root),
    db.basePackageTable.toArray(),
    db.packageDependencyTable.toArray(),
    sourceRoot && selectedRoots(sourceRoot).length > 0
      ? queryPackages(sourceRoot)
      : Promise.resolve<PackageRecord[] | null>(null)
  ])

  const latestVersion = new Map<string, number>()
  for (const row of allRows) {
    const version = Number(row.version)
    if (!Number.isFinite(version)) continue
    const key = `${row.author}.${row.packageName}`.toLowerCase()
    const prev = latestVersion.get(key)
    if (prev === undefined || version > prev) latestVersion.set(key, version)
  }

  const sourceNames =
    sourceRows && sourceRows.length > 0
      ? new Set(sourceRows.map((row) => stemOf(row.fileName).toLowerCase()))
      : null
  const direct = new Map<string, Set<string>>()
  const prefix = new Map<string, Set<string>>()
  for (const dependency of dependencyRows) {
    const referrer = dependency.filename.toLowerCase()
    if (sourceNames && !sourceNames.has(referrer)) continue
    const name = stemOf(dependency.dependency).toLowerCase()
    const exact = direct.get(name)
    if (exact) exact.add(referrer)
    else direct.set(name, new Set([referrer]))
    const parts = name.split('.')
    if (parts.length >= 2) {
      const key = `${parts[0]}.${parts[1]}.`
      const bucket = prefix.get(key)
      if (bucket) bucket.add(referrer)
      else prefix.set(key, new Set([referrer]))
    }
  }

  const byPackage = new Map<string, PackageRecord[]>()
  for (const row of rows) {
    const key = `${row.creator.toLowerCase()}.${row.packageName.toLowerCase()}`
    const bucket = byPackage.get(key) ?? []
    bucket.push(row)
    byPackage.set(key, bucket)
  }

  const out: OldVersionGroup[] = []
  for (const bucket of byPackage.values()) {
    if (bucket.length < 2) continue
    const versions = [...bucket]
      .sort((a, b) => a.fileName.localeCompare(b.fileName))
      .map<OldVersionRow>((row) => {
        const key = `${row.creator}.${row.packageName}`.toLowerCase()
        const dependents = new Set(direct.get(stemOf(row.fileName).toLowerCase()) ?? [])
        const version = Number(row.version)
        const latest = latestVersion.get(key)
        if (Number.isFinite(version) && latest !== undefined && version >= latest) {
          for (const referrer of prefix.get(`${key}.`) ?? []) dependents.add(referrer)
        }
        return { ...row, dependentCount: dependents.size }
      })
    out.push({
      key: `${versions[0].creator}.${versions[0].packageName}`,
      creator: versions[0].creator,
      packageName: versions[0].packageName,
      versions
    })
  }
  return out.sort((a, b) => a.key.localeCompare(b.key))
}

/**
 * 删除文件后同步移除数据库行（原版 `PackagePathService.deleteFromDatabase`）。
 *
 * 文件删除由主进程完成，IndexedDB 不在主进程可见范围内；不清理的话
 * 「扫描结果」会一直列出磁盘上已经不存在的文件。
 */
export async function forgetPackagesByPath(paths: readonly string[]): Promise<void> {
  if (paths.length === 0) return
  const db = getPackageDatabase()
  const targets = new Set(paths.map((path) => path.toLowerCase()))
  const allRows = await db.basePackageTable.toArray()
  const rows = allRows.filter((row) => targets.has(row.filepath.toLowerCase()))
  if (rows.length === 0) return
  // 同一 filename 可能还有另一个库根的副本；依赖行按 filename 共享，
  // 只有最后一个副本被删掉时才清依赖，否则会把仍在使用的副本的依赖一起删掉。
  const remainingFilenames = new Set(
    allRows.filter((row) => !targets.has(row.filepath.toLowerCase())).map((row) => row.filename)
  )
  const filenames = [...new Set(rows.map((row) => row.filename))]
  await db.transaction(
    'rw',
    db.basePackageTable,
    db.packagePathTable,
    db.packageDependencyTable,
    async () => {
      for (const row of rows) {
        if (typeof row.id === 'number') await db.basePackageTable.delete(row.id)
      }
      await db.packagePathTable
        .where('filepath')
        .anyOf(rows.map((row) => row.filepath))
        .delete()
      for (const filename of filenames) {
        if (remainingFilenames.has(filename)) continue
        await db.packageDependencyTable.where('filename').equals(filename).delete()
        await db.packageDependencyTable.where('dependency').equals(filename).delete()
      }
    }
  )
}

export interface UnusedPackageEntry extends PackageRecord {
  /** 体积，便于按可回收空间排序 */
  size: number
}

/**
 * 不被需要的包：没有任何已入库包依赖它。
 *
 * 数据源是 `packageDependencyTable`（VAR 同步写入的包依赖）。
 * `considerPresetDependency` 打开时，再把预设声明的依赖包名并入「被需要」集合
 * —— 原版「考虑预设依赖关系」开关就是这条口径；默认关闭。
 * 不含场景引用（场景引用的扫描归 A7/C5），UI 上不要把它说成「绝对安全」。
 */
export async function findUnusedPackages(
  root?: RootSelector,
  sourceRoot?: RootSelector,
  considerPresetDependency = false
): Promise<UnusedPackageEntry[]> {
  const db = getPackageDatabase()
  const [rows, dependencyRows, sourceRows, presetNames] = await Promise.all([
    queryPackages(root),
    db.packageDependencyTable.toArray(),
    sourceRoot && selectedRoots(sourceRoot).length > 0
      ? queryPackages(sourceRoot)
      : Promise.resolve([]),
    considerPresetDependency ? queryPresetDependencyNames(sourceRoot) : Promise.resolve([])
  ])
  // `packageDependencyTable.filename` 是引用方包的 stem；
  // 「被需要来源」选了库根时，只统计这些库根里的引用方。
  const sourceNames =
    selectedRoots(sourceRoot).length > 0
      ? new Set(sourceRows.map((row) => row.fileName.replace(/\.var$/i, '').toLowerCase()))
      : null
  // 被引用包的 filename（含版本），与 basePackageTable.filename 同形
  const referenced = new Set(
    dependencyRows
      .filter((row) => !sourceNames || sourceNames.has(row.filename.toLowerCase()))
      .map((row) => row.dependency.toLowerCase())
  )
  // 预设依赖串是包名主干（不含版本），按 `creator.package` 匹配所有版本。
  const referencedBase = new Set(presetNames.map((name) => name.toLowerCase()))
  return rows
    .filter((row) => {
      const stem = row.fileName.replace(/\.var$/i, '').toLowerCase()
      return (
        !referenced.has(stem) &&
        !referenced.has(row.fileName.toLowerCase()) &&
        !referencedBase.has(dependencyPackageBaseName(row.fileName))
      )
    })
    .map((row) => ({ ...row, size: row.size }))
    .sort((a, b) => b.size - a.size)
}

/**
 * 数据库里的 VAR 路径行数——底部状态条 `Database: N` 的数字来源。
 *
 * 对应 1.2.2 的 `PackagePathMapper.countAll()`：数的是**已入库的包路径**，
 * 不是磁盘文件数（首次同步完成前会是 0，与原版一致）。
 */
export async function countPackages(): Promise<number> {
  return getPackageDatabase().packagePathTable.count()
}

/** 清空预设索引（1.2.2 的 `clearPresetsDatabase`）。 */
export async function clearPresetIndex(): Promise<void> {
  await getPresetDatabase().basePresetTable.clear()
}

/** 清空按需启动方案与分组。 */
export async function clearDemandIndex(): Promise<void> {
  const db = getDemandDatabase()
  await db.transaction(
    'rw',
    db.demandPlanTable,
    db.demandGroupTable,
    db.demandUsingPlanTable,
    async () => {
      await db.demandPlanTable.clear()
      await db.demandGroupTable.clear()
      await db.demandUsingPlanTable.clear()
    }
  )
}

/** 清空合集、分组、条目、动态规则、标签定义与评分记录。 */
export async function clearCollections(): Promise<void> {
  const db = getCollectionDatabase()
  // Dexie 的 transaction 最多接受 5 个表参数（+ 模式 + 回调），所以拆成两个事务。
  // 清空操作本身幂等，中途失败重跑即可，不需要跨表原子性。
  await db.transaction(
    'rw',
    db.collectionTable,
    db.collectionGroupTable,
    db.collectionItemTable,
    async () => {
      await db.collectionTable.clear()
      await db.collectionGroupTable.clear()
      await db.collectionItemTable.clear()
    }
  )
  await db.transaction(
    'rw',
    db.dynamicRuleTable,
    db.varAnnotationTable,
    db.tagDefinitionTable,
    async () => {
      await db.dynamicRuleTable.clear()
      await db.varAnnotationTable.clear()
      await db.tagDefinitionTable.clear()
    }
  )
}

export async function clearPackageIndex(): Promise<void> {
  const db = getPackageDatabase()
  await db.transaction(
    'rw',
    db.basePackageTable,
    db.packagePathTable,
    db.packageDependencyTable,
    db.addonLibraryTable,
    async () => {
      await db.basePackageTable.clear()
      await db.packagePathTable.clear()
      await db.packageDependencyTable.clear()
      await db.addonLibraryTable.clear()
    }
  )
}

// ── 预设索引（PresetDatabase v3） ───────────────────────────────────

export async function replacePresets(root: string, rows: readonly BasePresetRow[]): Promise<void> {
  const db = getPresetDatabase()
  await db.transaction('rw', db.basePresetTable, async () => {
    await db.basePresetTable.where('gameId').equals(root).delete()
    if (rows.length > 0) await db.basePresetTable.bulkPut([...rows])
  })
}

export async function queryPresets(root: string): Promise<BasePresetRow[]> {
  return getPresetDatabase().basePresetTable.where('gameId').equals(root).toArray()
}

// ── 合集（CollectionDatabase v4） ───────────────────────────────────

export interface CollectionGroupView {
  id: string
  name: string
  builtin: boolean
}

export interface CollectionView {
  id: string
  name: string
  groupId: string
  items: string[]
  updatedAt: number
  /** 合集描述（原版卡片/列表的「描述」列）；`loadCollections` 总会填上 */
  description?: string
  /** `manual` 手工合集 / `dynamic` 动态合集（原版「类型」列：手动 / 动态） */
  type?: 'manual' | 'dynamic'
  /** 自定义缩略图（文件名或 data URL）；空表示用首个成员缩略图或占位 */
  customThumbnail?: string | null
  /** 创建时间（原版详情头卡「创建于 日期」）；老数据缺省时回落 updatedAt */
  createdAt?: number
  /** 独占模式（原版详情头卡开关） */
  exclusive?: boolean
}

export async function loadCollections(): Promise<{
  groups: CollectionGroupView[]
  collections: CollectionView[]
}> {
  const db = getCollectionDatabase()
  const [groupRows, collectionRows, itemRows] = await Promise.all([
    db.collectionGroupTable.toArray(),
    db.collectionTable.toArray(),
    db.collectionItemTable.toArray()
  ])
  const itemsByCollection = new Map<string, string[]>()
  for (const row of itemRows) {
    const list = itemsByCollection.get(row.collectionId) ?? []
    list.push(row.varFilename)
    itemsByCollection.set(row.collectionId, list)
  }
  // 动态合集成员按需计算（原版 dynamicRuleTable；规则只认本仓首启种子的两条）：
  //   rating>=7（10 分制）→ 本仓 5 星制取 >=4；metaCreatedWithin 30 day → 包 metaCreateTime 30 天内
  const dynamicIds = new Set(
    collectionRows.filter((row) => row.type === 'dynamic').map((row) => row.id)
  )
  if (dynamicIds.size > 0) {
    const [ruleRows, ratings, pkgRows] = await Promise.all([
      db.dynamicRuleTable.toArray(),
      db.varAnnotationTable.toArray(),
      getPackageDatabase().basePackageTable.toArray()
    ])
    const rules = new Map(ruleRows.map((row) => [row.collectionId, row.ruleJson ?? '']))
    const rated = new Set(
      ratings.filter((row) => row.rating >= 4).map((row) => stemOf(row.filename))
    )
    const since = Date.now() - 30 * 24 * 60 * 60 * 1000
    for (const id of dynamicIds) {
      const rule = rules.get(id)
      if (!rule) continue
      let members: string[] = []
      if (rule.includes('metaCreatedWithin')) {
        members = pkgRows.filter((row) => row.metaCreateTime >= since).map((row) => row.filename)
      } else if (rule.includes('"rating"')) {
        members = [...rated]
      }
      if (members.length > 0) itemsByCollection.set(id, members)
    }
  }
  return {
    groups: groupRows
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((row) => ({ id: row.id, name: row.name, builtin: row.source === 'system' })),
    collections: collectionRows
      .sort((a, b) => a.sortOrder - b.sortOrder || b.updatedAt - a.updatedAt)
      .map((row) => ({
        id: row.id,
        name: row.name,
        groupId: row.belongGroupId,
        items: itemsByCollection.get(row.id) ?? [],
        updatedAt: row.updatedAt,
        description: row.description ?? '',
        type: row.type === 'dynamic' ? 'dynamic' : 'manual',
        customThumbnail: row.customThumbnail ?? null,
        createdAt: row.createdAt,
        exclusive: row.exclusive
      }))
  }
}

export async function saveCollections(
  groups: readonly CollectionGroupView[],
  collections: readonly CollectionView[]
): Promise<void> {
  const db = getCollectionDatabase()
  const now = Date.now()
  await db.transaction(
    'rw',
    db.collectionGroupTable,
    db.collectionTable,
    db.collectionItemTable,
    async () => {
      const existingGroups = await db.collectionGroupTable.toArray()
      const groupCreated = new Map(existingGroups.map((row) => [row.id, row.createdAt]))
      const groupRows: CollectionGroupRow[] = groups.map((group) => ({
        id: group.id,
        name: group.name,
        source: group.builtin ? 'system' : 'user',
        createdAt: groupCreated.get(group.id) ?? now
      }))
      if (groupRows.length > 0) await db.collectionGroupTable.bulkPut(groupRows)
      const keepGroups = new Set(groupRows.map((row) => row.id))
      for (const row of existingGroups)
        if (!keepGroups.has(row.id)) await db.collectionGroupTable.delete(row.id)

      const existingCollections = await db.collectionTable.toArray()
      const created = new Map(existingCollections.map((row) => [row.id, row.createdAt]))
      const collectionRows: CollectionRow[] = collections.map((collection, index) => ({
        id: collection.id,
        name: collection.name,
        parentId: '',
        type: collection.type === 'dynamic' ? 'dynamic' : 'manual',
        source: groupRows.find((row) => row.id === collection.groupId)?.source ?? 'user',
        exclusive: collection.exclusive === true,
        createdAt: created.get(collection.id) ?? now,
        updatedAt: now,
        sortOrder: index,
        belongGroupId: collection.groupId,
        description: collection.description,
        customThumbnail: collection.customThumbnail
      }))
      if (collectionRows.length > 0) await db.collectionTable.bulkPut(collectionRows)
      const keepCollections = new Set(collectionRows.map((row) => row.id))
      for (const row of existingCollections) {
        if (keepCollections.has(row.id)) continue
        await db.collectionTable.delete(row.id)
        await db.collectionItemTable.where('collectionId').equals(row.id).delete()
      }

      for (const collection of collections) {
        const current = await db.collectionItemTable
          .where('collectionId')
          .equals(collection.id)
          .toArray()
        const desired = new Set(collection.items)
        for (const row of current) {
          if (!desired.has(row.varFilename)) await db.collectionItemTable.delete(row.id)
        }
        const present = new Set(current.map((row) => row.varFilename))
        const missing: CollectionItemRow[] = collection.items
          .filter((varFilename) => !present.has(varFilename))
          .map((varFilename) => ({
            id: `${collection.id}::${varFilename}`,
            collectionId: collection.id,
            varFilename
          }))
        if (missing.length > 0) await db.collectionItemTable.bulkPut(missing)
      }
    }
  )
}

export interface CollectionMembershipResult {
  /** 实际发生变化的合集数 */
  collections: number
  /** 新增的「合集—VAR」关系数（已存在的不计） */
  added: number
}

/**
 * 把若干 VAR 文件名加入指定合集。
 *
 * 只增不删：同一文件重复加入是幂等的；未选中的合集完全不动。合集页与
 * VAR 页的批量操作共用这一条路径，避免两边各写一套 `saveCollections`。
 */
export async function addFilenamesToCollections(
  collectionIds: readonly string[],
  filenames: readonly string[]
): Promise<CollectionMembershipResult> {
  const ids = new Set(collectionIds)
  const files = [...new Set(filenames.filter((name) => name.length > 0))]
  const result: CollectionMembershipResult = { collections: 0, added: 0 }
  if (ids.size === 0 || files.length === 0) return result

  const { groups, collections } = await loadCollections()
  const now = Date.now()
  for (const collection of collections) {
    if (!ids.has(collection.id)) continue
    const present = new Set(collection.items)
    let changed = false
    for (const filename of files) {
      if (present.has(filename)) continue
      present.add(filename)
      changed = true
      result.added += 1
    }
    if (!changed) continue
    collection.items = [...present]
    collection.updatedAt = now
    result.collections += 1
  }
  if (result.collections > 0) await saveCollections(groups, collections)
  return result
}

/** 从单个合集移除一个 VAR 文件名；不存在时为空操作。 */
export async function removeFilenameFromCollection(
  collectionId: string,
  filename: string
): Promise<boolean> {
  const { groups, collections } = await loadCollections()
  const collection = collections.find((item) => item.id === collectionId)
  if (!collection || !collection.items.includes(filename)) return false
  collection.items = collection.items.filter((item) => item !== filename)
  collection.updatedAt = Date.now()
  await saveCollections(groups, collections)
  return true
}

// ── 按需启动方案（DemandDatabase v4） ───────────────────────────────

export interface DemandGroupView {
  id: string
  name: string
}

export interface DemandPlanView {
  id: string
  name: string
  groupId: string
  createdAt: number
  /** 方案包含的 VAR 文件名；「生成链接」据此建软链 */
  varNames?: string[]
}

/** 按需启动同步所需的路径解析结果（相对库根）。 */
export interface DemandPlanPaths {
  /** 方案包含的 VAR 绝对路径 */
  varPaths: string[]
  /** 这些 VAR 的依赖包绝对路径（已去重，不含方案自身的包） */
  dependencyPaths: string[]
  /** 库里找不到对应文件的包名（用于提示） */
  missingVarNames: string[]
}

/**
 * 把「方案里的包名」解析成磁盘路径 + 依赖闭包。
 *
 * 与原版 `DemandService.getPlans` 同口径：
 * - 包名匹配 `basePackageTable.filename`（不含 `.var`）；
 * - 依赖取 `packageDependencyTable` 的 `dependency` 字段，再按「包名主干 + 最高版本」
 *   在已装包里找文件；显式版本依赖要求版本 ≥ 要求值。
 *
 * 不跨库根查找依赖（原版也只在本库内找；找不到就记缺失）。
 */
export async function resolveDemandPlanPaths(
  root: string,
  varNames: readonly string[]
): Promise<DemandPlanPaths> {
  const db = getPackageDatabase()
  const [baseRows, depRows] = await Promise.all([
    db.basePackageTable.toArray(),
    db.packageDependencyTable.toArray()
  ])
  const prefix = root.replace(/\\/g, '/').toLowerCase()
  const installed = baseRows.filter((row) =>
    row.filepath.replace(/\\/g, '/').toLowerCase().startsWith(`${prefix}/`)
  )
  const byFilename = new Map(installed.map((row) => [row.filename.toLowerCase(), row]))
  const filesByName = new Map<string, string>()
  for (const row of installed) {
    const name = row.filename.toLowerCase()
    const existing = filesByName.get(name)
    if (!existing || row.metaCreateTime > (byFilename.get(name)?.metaCreateTime ?? 0)) {
      filesByName.set(name, row.filepath)
    }
  }

  const wanted = new Set(varNames.map((name) => name.replace(/\.var$/i, '').toLowerCase()))
  const varPaths: string[] = []
  const missingVarNames: string[] = []
  for (const name of varNames) {
    const path = filesByName.get(name.replace(/\.var$/i, '').toLowerCase())
    if (path) varPaths.push(path)
    else missingVarNames.push(name)
  }

  // 依赖闭包：只解析一层（依赖的依赖由 VaM 自己递归，原版同样只建一层）
  const dependencies = new Set<string>()
  for (const name of wanted) {
    for (const row of depRows) {
      if (row.filename.toLowerCase() === name) dependencies.add(row.dependency)
    }
  }
  const installedNames = new Set(installed.map((row) => row.filename.toLowerCase()))
  const dependencyPaths: string[] = []
  for (const dependency of dependencies) {
    const matched = matchDependencyFiles(
      [dependency],
      installed.map((row) => row.filepath)
    )
    for (const path of matched) {
      const fileName = path.replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? ''
      if (wanted.has(fileName.replace(/\.var$/i, ''))) continue
      if (installedNames.has(fileName)) dependencyPaths.push(path)
    }
  }

  return { varPaths, dependencyPaths, missingVarNames }
}

export async function loadDemand(gameRoot = ''): Promise<{
  groups: DemandGroupView[]
  plans: DemandPlanView[]
  /** 当前库根下「使用中」的方案 id；原版存在 demandUsingPlanTable */
  usingPlanIds: string[]
}> {
  const db = getDemandDatabase()
  const [groups, plans, using] = await Promise.all([
    db.demandGroupTable.toArray(),
    db.demandPlanTable.toArray(),
    gameRoot
      ? db.demandUsingPlanTable.where('belongGameId').equals(gameRoot).toArray()
      : Promise.resolve([] as DemandUsingPlanRow[])
  ])
  return {
    groups: groups
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((row) => ({ id: row.id, name: row.name })),
    plans: plans
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((row) => ({
        id: row.id,
        name: row.name,
        groupId: row.belongGroupId,
        createdAt: row.createdAt,
        ...(row.includeVarNames && row.includeVarNames.length > 0
          ? { varNames: row.includeVarNames }
          : {})
      })),
    usingPlanIds: using.map((row) => row.planId)
  }
}

/**
 * 持久化当前库根的「使用中方案」。
 *
 * 原版每次勾选方案都会写一行 `DemandUsingPlan`（planId + belongGameId），
 * 重新打开页面时按库根读回；本仓此前只把 selected 放在内存，切页即丢。
 * 先删该库根的旧行再批量写，避免取消勾选后残留。
 */
export async function saveUsingPlans(gameRoot: string, planIds: readonly string[]): Promise<void> {
  if (!gameRoot) return
  const db = getDemandDatabase()
  const ids = [...new Set(planIds.filter((id) => id.length > 0))]
  const now = Date.now()
  await db.transaction('rw', db.demandUsingPlanTable, async () => {
    await db.demandUsingPlanTable.where('belongGameId').equals(gameRoot).delete()
    if (ids.length === 0) return
    const rows: DemandUsingPlanRow[] = ids.map((planId) => ({
      id: `${gameRoot}::${planId}`,
      planId,
      belongGameId: gameRoot,
      createdAt: now
    }))
    await db.demandUsingPlanTable.bulkPut(rows)
  })
}

export async function saveDemand(
  groups: readonly DemandGroupView[],
  plans: readonly DemandPlanView[]
): Promise<void> {
  const db = getDemandDatabase()
  const now = Date.now()
  await db.transaction('rw', db.demandGroupTable, db.demandPlanTable, async () => {
    const existingGroups = await db.demandGroupTable.toArray()
    const created = new Map(existingGroups.map((row) => [row.id, row.createdAt]))
    const groupRows: DemandGroupRow[] = groups.map((group) => ({
      id: group.id,
      name: group.name,
      createdAt: created.get(group.id) ?? now
    }))
    if (groupRows.length > 0) await db.demandGroupTable.bulkPut(groupRows)
    const keepGroups = new Set(groupRows.map((row) => row.id))
    for (const row of existingGroups)
      if (!keepGroups.has(row.id)) await db.demandGroupTable.delete(row.id)

    const existingPlans = await db.demandPlanTable.toArray()
    const planRows: DemandPlanRow[] = plans.map((plan) => ({
      id: plan.id,
      name: plan.name,
      createdAt: plan.createdAt,
      type: 'manual',
      belongGroupId: plan.groupId,
      ...(plan.varNames && plan.varNames.length > 0 ? { includeVarNames: plan.varNames } : {})
    }))
    if (planRows.length > 0) await db.demandPlanTable.bulkPut(planRows)
    const keepPlans = new Set(planRows.map((row) => row.id))
    for (const row of existingPlans)
      if (!keepPlans.has(row.id)) await db.demandPlanTable.delete(row.id)
  })
}

// ── 评分标注（1.2.2 `varAnnotationTable`） ─────────────────────────

export interface VarRatingEntry {
  /** 包文件名（含 `.var`），与 `basePackageTable.filename` 的 `.var` 形式对应 */
  filename: string
  /** 1–5 星；0 表示清空评分 */
  rating: number
  updatedAt: number
}

/**
 * 读全部人工评分。
 *
 * 只保留 1–5 的评分：历史上可能存在 0 或越界值（清空残留、手改库），
 * 把它们当有效评分会让「平均分」与「已评分数」都失真。
 */
export async function loadVarRatings(): Promise<VarRatingEntry[]> {
  const db = getCollectionDatabase()
  const rows = await db.varAnnotationTable.toArray()
  return rows
    .filter((row) => Number.isFinite(row.rating) && row.rating >= 1 && row.rating <= 5)
    .map((row) => ({ filename: row.filename, rating: row.rating, updatedAt: row.updatedAt }))
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

/** 读单个包的评分；没有记录时返回 0（供 Var 详情抽屉的星级控件）。 */
export async function loadVarRating(filename: string): Promise<number> {
  if (!filename) return 0
  const stem = stemOf(filename)
  const rows = await getCollectionDatabase().varAnnotationTable.toArray()
  const row = rows.find((item) => stemOf(item.filename) === stem)
  return row && Number.isFinite(row.rating) ? row.rating : 0
}

/**
 * 写一个包的评分。`rating <= 0` 删除记录（不是存 0）——
 * 存 0 会让「已评分」计数把它算进去。
 */
export async function saveVarRating(filename: string, rating: number): Promise<void> {
  const db = getCollectionDatabase()
  if (!filename) throw new Error('评分必须指定包文件名')
  const stem = stemOf(filename)
  if (!Number.isFinite(rating) || rating <= 0) {
    await db.varAnnotationTable.delete(filename)
    // 历史数据可能用不含 `.var` 的主键，按主干再删一次
    if (stem !== filename) await db.varAnnotationTable.delete(stem)
    return
  }
  const clamped = Math.min(5, Math.max(1, Math.round(rating)))
  if (stem !== filename) await db.varAnnotationTable.delete(stem)
  await db.varAnnotationTable.put({ filename, rating: clamped, updatedAt: Date.now() })
}

// ── 统计页数据源（1.2.2 MemberStatistics 四个标签） ──────────────

export interface StatisticsSource {
  packages: BasePackageRow[]
  pathRows: PackagePathRow[]
  addonLibraries: AddonLibraryRow[]
  dependencies: PackageDependencyRow[]
  presets: BasePresetRow[]
  collections: CollectionView[]
  ratings: VarAnnotationRow[]
  tags: { id: string; name: string; color?: string }[]
}

/**
 * 一次性取统计页所需数据。
 *
 * 与 1.2.2 `useStatisticsData()` 同口径：`basePackageTable` / `packagePathTable` /
 * `addonLibraryTable` / `packageDependencyTable` / `basePresetTable` /
 * `collectionTable`+`collectionItemTable`（动态合集已展开）/ `varAnnotationTable` /
 * `tagDefinitionTable`。计算在 `utils/statistics-model.ts` 的纯函数里做。
 */
export async function loadStatisticsSource(): Promise<StatisticsSource> {
  const packagesDb = getPackageDatabase()
  const presetDb = getPresetDatabase()
  const collectionDb = getCollectionDatabase()
  const [packages, pathRows, addonLibraries, dependencies, presets, collections, ratings, tags] =
    await Promise.all([
      packagesDb.basePackageTable.toArray(),
      packagesDb.packagePathTable.toArray(),
      packagesDb.addonLibraryTable.toArray(),
      packagesDb.packageDependencyTable.toArray(),
      presetDb.basePresetTable.toArray(),
      loadCollections(),
      collectionDb.varAnnotationTable.toArray(),
      collectionDb.tagDefinitionTable.toArray()
    ])
  return {
    packages,
    pathRows,
    addonLibraries,
    dependencies,
    presets,
    collections: collections.collections,
    ratings,
    tags: tags.map((tag) => ({ id: tag.id, name: tag.name, color: tag.color }))
  }
}
