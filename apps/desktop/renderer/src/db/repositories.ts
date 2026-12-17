import type { CommonFolder, VarPackageInfo } from '@vamtidy/contracts'
import { isDependencyMatch, parseVarFileName } from '@vamtidy/vam-formats'
import { api } from '../api'
import { mapConcurrent } from '../utils/concurrency'
import { dependencyPackageBaseName, matchDependencyFiles } from '../utils/preset-dependencies'
import { matchPresetDependencies } from '../utils/var-filter'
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
/**
 * 分类规则版本。1 = 旧展示规则（Appearance/Skin `.vap`、条目小写化）。
 * 2 = 1.2.2 `PackageUtil2.parseCategory/parseCategoryList` 口径（首版曾把
 *     `categoryList[0]` 当主标签，导致多标签包主标签错成 Looks）。
 * 3 = 主标签改用 `parseCategory` 单独计算。
 * 4 = 类型判定改用完整中央目录（含空目录条目）+ 无分类包不再残留 `['other']`。
 * 旧索引缺该字段/版本落后时强制重解析一次，避免类型标签一直停留在旧值。
 */
const CATEGORY_RULE_VERSION = 4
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

/** 读取全部游戏本体行（判重与列表都应以落库记录为准）。 */
export async function loadGameDirectories(): Promise<GameDirectoryRow[]> {
  return getCommonDatabase().gameDirectoryTable.toArray()
}

/** 读取某个库根对应的游戏本体行（开始页启动目标与命名）。 */
export async function loadGameDirectory(root: string): Promise<GameDirectoryRow | undefined> {
  const rows = await loadGameDirectories()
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
    ...(Array.isArray(info.categoryList) ? { categoryList: info.categoryList } : {}),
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
    // `categoryRuleVersion` 缺失/落后 = 类型规则升级：重解析一次，刷新 category/categoryTypes
    return (
      !prev ||
      prev.mtime !== mtimes.get(filePath) ||
      prev.metaTimeZip !== true ||
      prev.categoryRuleVersion !== CATEGORY_RULE_VERSION
    )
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

  // 磁盘上已消失的包先删，避免中途失败留下「库里有、磁盘没有」的行。
  // **只清当前库根**下的行：多库根共存时按全表清理会把别的库索引一起删掉
  // （旧实现只同步活动库根，所以全表清理从未暴露）。
  const onDisk = new Set(files.map((filePath) => filePath.toLowerCase()))
  const addonPrefix = `${normalizeWindowsPath(addonDir).toLowerCase()}\\`
  const stalePathRows = pathRows.filter((row) => {
    const key = row.filepath.toLowerCase()
    return (row.addonId === root || key.startsWith(addonPrefix)) && !onDisk.has(key)
  })
  const staleBaseRows = baseRows.filter((row) => {
    if (!row.filepath) return false
    const key = row.filepath.toLowerCase()
    return (row.gameRoot === root || key.startsWith(addonPrefix)) && !onDisk.has(key)
  })
  summary.removed = staleBaseRows.length
  await db.transaction(
    'rw',
    db.basePackageTable,
    db.packagePathTable,
    db.packageDependencyTable,
    db.addonLibraryTable,
    async () => {
      // 只 upsert 当前库根：其余库目录的行必须保留（原版也是逐库维护）。
      // 名称以库目录页/原版编辑弹窗写入的为准，同步不覆盖用户命名。
      const existingAddon = await db.addonLibraryTable.get(root)
      await db.addonLibraryTable.put({
        id: root,
        name: existingAddon?.name?.trim() || baseNameOf(addonDir),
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
      // 同名包可能在另一个库根仍有副本（多库根共存）：只有最后一个副本被
      // 清掉时才删除共享的依赖行，否则会把另一库仍在用的依赖一起删掉。
      const staleIdSet = new Set(staleIds)
      const remainingNames = new Set(
        baseRows
          .filter((row) => row.id === undefined || !staleIdSet.has(row.id))
          .map((row) => row.filename.toLowerCase())
      )
      for (const filename of staleNames) {
        if (remainingNames.has(filename.toLowerCase())) continue
        await db.packageDependencyTable.where('filename').equals(filename).delete()
        await db.packageDependencyTable.where('dependency').equals(filename).delete()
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
          categoryTypes = info.categoryList ?? []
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
        categoryRuleVersion:
          status === 'Normal' ? CATEGORY_RULE_VERSION : prev?.categoryRuleVersion,
        // 第一阶段不解析依赖时清掉标记，让第二阶段重新补（含 0 依赖的包也会标完成）
        ...(withDependencies ? { dependenciesSynced: true } : { dependenciesSynced: false }),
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
    .filter((row) => options.force || row.dependenciesSynced !== true)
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
    const updates: { id: number; count: number; synced: boolean }[] = []
    for (const [filePath, list] of dependencies) {
      const row = byPath.get(filePath)
      if (!row || typeof row.id !== 'number') continue
      updates.push({ id: row.id, count: list.length, synced: true })
      for (const dependency of list) {
        deps.push({ id: `${row.filename}::${dependency}`, filename: row.filename, dependency })
      }
    }

    await db.transaction('rw', db.basePackageTable, db.packageDependencyTable, async () => {
      for (const update of updates) {
        await db.basePackageTable.update(update.id, {
          dependenciesCount: update.count,
          dependenciesSynced: update.synced
        })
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

/**
 * 预设里声明的依赖名。
 *
 * 原版 `package_names` 是首选；旧数据/测试里可能是空数组而依赖写在
 * `dependencies`，空数组不能把后备字段挡住（`??` 会误把 `[]` 当有效值）。
 */
function presetDependencyNames(preset: BasePresetRow): string[] {
  if (Array.isArray(preset.package_names) && preset.package_names.length > 0) {
    return preset.package_names
  }
  return Array.isArray(preset.dependencies) ? preset.dependencies : []
}

/**
 * 每个 VAR 被多少个预设引用（原版抽屉「被预设需要」的计数口径）。
 *
 * 一个预设即使多次引用同一个包也只计一次；匹配语义用
 * `isDependencyMatch`：显式版本全等、`.latest`/`.minN` 只比 `Creator.Package`。
 */
async function countPresetReferences(
  rows: readonly BasePackageRow[]
): Promise<Map<string, number>> {
  const counts = new Map<string, number>()
  if (rows.length === 0) return counts
  let presets: BasePresetRow[]
  try {
    presets = await getPresetDatabase().basePresetTable.toArray()
  } catch {
    return counts
  }
  const exact = new Map<string, string[]>()
  const byBase = new Map<string, string[]>()
  for (const row of rows) {
    const exactList = exact.get(row.filename) ?? []
    exactList.push(row.filename)
    exact.set(row.filename, exactList)
    const parts = row.filename.split('.')
    if (parts.length === 3) {
      const base = `${parts[0]}.${parts[1]}`
      const baseList = byBase.get(base) ?? []
      baseList.push(row.filename)
      byBase.set(base, baseList)
    }
  }
  for (const preset of presets) {
    const matched = new Set<string>()
    for (const name of presetDependencyNames(preset)) {
      const parts = name.split('.')
      const keys =
        parts.length === 3 && (parts[2] === 'latest' || parts[2].startsWith('min'))
          ? (byBase.get(`${parts[0]}.${parts[1]}`) ?? [])
          : (exact.get(name) ?? [])
      for (const key of keys) matched.add(key)
    }
    for (const key of matched) counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

export interface QueryPackagesOptions {
  /** 是否计算「被预设需要」计数（默认 true；只做成员/依赖判断的调用方可关闭） */
  requiredBy?: boolean
  /** 是否按文件名排序（默认 true；结果只进 Set/Map 的调用方可关闭） */
  sorted?: boolean
}

/** 查询索引（按库根过滤）。`filepath` / `gameRoot` 不在 schema 索引内，内存过滤。 */
export async function queryPackages(
  root?: RootSelector,
  options: QueryPackagesOptions = {}
): Promise<PackageRecord[]> {
  const db = getPackageDatabase()
  const rows = await db.basePackageTable.toArray()
  const prefixes = rootPrefixes(root)
  const filtered =
    prefixes.length === 0
      ? rows
      : rows.filter((row) =>
          prefixes.some((prefix) => row.filepath.toLowerCase().startsWith(prefix))
        )
  // 「被需要」只对最终展示的候选行计数，且固定读全部已入库预设；
  // 只做文件存在性判断的调用方传 requiredBy:false 可直接省掉整张预设表读取。
  const requiredBy =
    options.requiredBy === false ? new Map<string, number>() : await countPresetReferences(filtered)
  if (options.sorted !== false) filtered.sort((a, b) => a.filename.localeCompare(b.filename))
  return filtered.map((row) => ({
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
    requiredBy: requiredBy.get(row.filename) ?? 0
  }))
}

/**
 * 「被预设需要」抽屉列表：引用 `filename`（不含 `.var`）的预设。
 *
 * 与 1.2.2 `VarFileDetail` 的过滤一致：遍历全部预设的 `package_names`，
 * 用 `isDependencyMatch` 逐项匹配；返回 `filename` 供列表显示、`filepath`
 * 供同名缩略图读取。
 */
export async function queryPresetRefsForPackage(
  filename: string
): Promise<{ filepath: string; filename: string }[]> {
  const target = filename.replace(/\.var$/i, '')
  let presets: BasePresetRow[]
  try {
    presets = await getPresetDatabase().basePresetTable.toArray()
  } catch {
    return []
  }
  return presets
    .filter((preset) =>
      presetDependencyNames(preset).some((name) => isDependencyMatch(name, target))
    )
    .map((preset) => ({ filepath: preset.filepath, filename: preset.filename }))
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
  // `dependency` 在 Dexie schema 里有索引：直接按索引键等值取行，
  // 相比原 `.filter(...)` 全表扫描，O(N) 降为索引点查。
  const rows = await getPackageDatabase()
    .packageDependencyTable.where('dependency')
    .equals(stem)
    .toArray()
  return [...new Set(rows.map((row) => row.filename))].sort((a, b) => a.localeCompare(b))
}

// ── 清理页标签查询 ────────────────────────────────────────────────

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

/** 库目录卡片：`addonLibraryTable` 一行 + 该库已索引的 VAR 数（原版 `countByAddonId`）。 */
export interface AddonLibraryView extends AddonLibraryRow {
  varCount: number
}

/**
 * 读取全部库目录（原版 `AddonLibraryService.getAll`）。
 *
 * 顺序沿用 `addonLibraryTable` 主键序（原版 Dexie `getAll` 也是主键序），
 * 计数取 `packagePathTable.addonId` 的**已索引**行数——不是磁盘文件数：
 * 首次同步前为 0，与原版一致。
 */
export async function loadAddonLibraries(): Promise<AddonLibraryView[]> {
  const db = getPackageDatabase()
  const rows = await db.addonLibraryTable.toArray()
  const views: AddonLibraryView[] = []
  // `packagePathTable.addonId` 有索引：逐库 count 比把几千行全读进内存便宜
  for (const row of rows.sort((a, b) => a.id.localeCompare(b.id))) {
    const varCount = await db.packagePathTable.where('addonId').equals(row.id).count()
    views.push({ ...row, varCount })
  }
  return views
}

/** 新增 / 改名 / 改路径（原版 `addByAddPath` 与编辑弹窗的 `update`）。 */
export async function putAddonLibrary(row: AddonLibraryRow): Promise<void> {
  await getPackageDatabase().addonLibraryTable.put(row)
}

/**
 * 删除库目录并清掉它索引出的包。
 *
 * 原版删除后跑一次 `startInitialPackageSync`，让“磁盘上没有的行”自然消失；
 * 本仓按库根精确清理（只在当前库根范围内比对），不会误删别的库的行。
 * 依赖行仍走 `forgetPackagesByPath`——同一 filename 可能还有别的库的副本。
 *
 * @returns 被清掉的包行数
 */
export async function removeAddonLibrary(root: string): Promise<number> {
  const db = getPackageDatabase()
  const prefix = `${normalizeWindowsPath(root).toLowerCase()}\\`
  const [pathRows, baseRows] = await Promise.all([
    db.packagePathTable.toArray(),
    db.basePackageTable.toArray()
  ])
  const paths = pathRows
    .filter((row) => row.addonId === root || row.filepath.toLowerCase().startsWith(prefix))
    .map((row) => row.filepath)
  // basePackageTable 里可能有路径行缺失的孤儿行，按 gameRoot / 前缀一并收
  for (const row of baseRows) {
    if (!row.filepath) continue
    if (row.gameRoot === root || row.filepath.toLowerCase().startsWith(prefix)) {
      paths.push(row.filepath)
    }
  }
  const unique = [...new Set(paths)]
  await forgetPackagesByPath(unique)
  await db.addonLibraryTable.delete(root)
  return unique.length
}

export interface AddonLibraryReconcile {
  views: AddonLibraryView[]
  /** 还没有索引结果（无行或 0 个包）的库根：调用方应后台补扫一次凑出计数。 */
  pending: string[]
}

/**
 * 把“库根 + AddonPackages 目录”对账进 `addonLibraryTable`（库目录页的数据源）。
 *
 * 与 `syncGameDirectories` 同一思路：主进程 `gameRoots` 是库列表唯一来源，
 * 这里把 IDB 行校准到它——名称沿用用户/编辑弹窗写的值，`isValid` 按包目录
 * 是否存在重新判定（原版只在添加/编辑时判定，页面长期显示过期状态），
 * 不在 `gameRoots` 里的旧行连同它索引的包一并清掉。
 */
export async function syncAddonLibraries(
  libraries: readonly { root: string; addonPath: string }[]
): Promise<AddonLibraryReconcile> {
  const db = getPackageDatabase()
  const existing = await db.addonLibraryTable.toArray()
  const known = new Set(libraries.map((library) => library.root))
  const pending: string[] = []
  for (const library of libraries) {
    const prev = existing.find((row) => row.id === library.root)
    let valid = prev?.isValid ?? false
    try {
      valid = (await api.fs.exists(library.addonPath)) as boolean
    } catch {
      // 探测失败沿用上一次的判定，不把「读不到」当成「不存在」
    }
    const unchanged =
      prev !== undefined && prev.isValid === valid && sameWindowsPath(prev.path, library.addonPath)
    if (!unchanged) {
      await db.addonLibraryTable.put({
        id: library.root,
        // 原版默认名取所选目录的基名（默认库即 “AddonPackages”）
        name: prev?.name?.trim() || baseNameOf(library.addonPath),
        path: library.addonPath,
        isValid: valid,
        gameId: library.root
      })
    }
    // 行不在、路径变了、或还没有任何索引结果（有效库）：交给调用方后台补扫
    const rowCount = await db.packagePathTable.where('addonId').equals(library.root).count()
    if (!unchanged || (valid && rowCount === 0)) pending.push(library.root)
  }
  for (const row of existing) if (!known.has(row.id)) await removeAddonLibrary(row.id)
  return { views: await loadAddonLibraries(), pending }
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

export async function loadCollections(preloaded?: {
  packageRows?: readonly BasePackageRow[]
  ratingRows?: readonly VarAnnotationRow[]
}): Promise<{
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
    const ruleRows = await db.dynamicRuleTable.toArray()
    const rules = new Map(ruleRows.map((row) => [row.collectionId, row.ruleJson ?? '']))
    const recentIds: string[] = []
    const ratingIds: string[] = []
    for (const id of dynamicIds) {
      const rule = rules.get(id) ?? ''
      if (rule.includes('metaCreatedWithin')) recentIds.push(id)
      else if (rule.includes('"rating"')) ratingIds.push(id)
    }
    if (recentIds.length > 0 || ratingIds.length > 0) {
      const since = Date.now() - 30 * 24 * 60 * 60 * 1000
      const [pkgRows, ratings] = await Promise.all([
        recentIds.length > 0
          ? preloaded?.packageRows
            ? Promise.resolve(preloaded.packageRows)
            : // metaCreateTime 有索引：只查 30 天窗口，避免为动态合集读整张包表
              getPackageDatabase()
                .basePackageTable.where('metaCreateTime')
                .aboveOrEqual(since)
                .toArray()
          : Promise.resolve([] as BasePackageRow[]),
        ratingIds.length > 0
          ? preloaded?.ratingRows
            ? Promise.resolve(preloaded.ratingRows)
            : db.varAnnotationTable.toArray()
          : Promise.resolve([] as VarAnnotationRow[])
      ])
      const recentMembers =
        recentIds.length > 0
          ? pkgRows.filter((row) => row.metaCreateTime >= since).map((row) => row.filename)
          : []
      const rated =
        ratingIds.length > 0
          ? new Set(ratings.filter((row) => row.rating >= 4).map((row) => stemOf(row.filename)))
          : new Set<string>()
      for (const id of recentIds)
        if (recentMembers.length > 0) itemsByCollection.set(id, [...recentMembers])
      for (const id of ratingIds) if (rated.size > 0) itemsByCollection.set(id, [...rated])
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

/** 自动规则：名称包含 / 路径前缀（原版 `includeAutomaticRules` 的两种类型）。 */
export interface DemandRule {
  type: 'name' | 'path'
  value: string
}

export interface DemandPlanView {
  id: string
  name: string
  groupId: string
  createdAt: number
  /** 方案包含的 VAR 文件名（含 `.var`）；「生成链接」据此建软链 */
  varNames?: string[]
  /** 方案引用的预设文件绝对路径（原版 `includePresetPaths`） */
  presetPaths?: string[]
  /** 预设解析出的 VAR 文件名（原版 `includePresetVarNames`） */
  presetVarNames?: string[]
  /** 方案引用的文件夹绝对路径（原版 `includeFolderPaths`） */
  folderPaths?: string[]
  /** 方案引用的合集 id（原版 `includeCollectionIds`） */
  collectionIds?: string[]
  /** 自动规则（原版 `includeAutomaticRules`） */
  rules?: DemandRule[]
  /** 三类来源各自的「自动带上依赖」开关 */
  varDependencyEnabled?: boolean
  presetDependencyEnabled?: boolean
  collectionDependencyEnabled?: boolean
  /** `manual` / `composite`（原版方案类型，列表按类型排序用） */
  type?: string
  /** 上次解析出的依赖包名（抽屉展示；生成链接时按开关重算） */
  varDependencyNames?: string[]
  presetDependencyNames?: string[]
  collectionDependencyNames?: string[]
}

/** 按需启动同步所需的路径解析结果（相对库根）。 */
export interface DemandPlanPaths {
  /** 方案包含的 VAR 绝对路径（含规则/预设/合集展开的包） */
  varPaths: string[]
  /** 这些 VAR 的依赖包绝对路径（已去重，不含方案自身的包） */
  dependencyPaths: string[]
  /** 文件夹绝对路径（进 `link-folders`） */
  folderPaths: string[]
  /** 三类来源解析出的 VAR 文件名（写回方案，抽屉展示用） */
  resolvedVarNames: string[]
  /** 预设解析出的 VAR 文件名（写回 `includePresetVarNames` 作离线缓存） */
  presetVarNames: string[]
  varDependencyNames: string[]
  presetDependencyNames: string[]
  collectionDependencyNames: string[]
  /** 规则/预设/合集里找不到对应文件的包名（用于提示） */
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
/** 已安装包索引：文件名（去扩展名，小写）→ 绝对路径，取同包最新版本。 */
interface InstalledIndex {
  rows: BasePackageRow[]
  byStem: Map<string, string>
  paths: string[]
  names: Set<string>
}

function buildInstalledIndex(rows: readonly BasePackageRow[], root: string): InstalledIndex {
  const prefix = root.replace(/\\/g, '/').toLowerCase()
  const installed = rows.filter((row) =>
    row.filepath.replace(/\\/g, '/').toLowerCase().startsWith(`${prefix}/`)
  )
  const byStem = new Map<string, string>()
  const byPath = new Map(installed.map((row) => [row.filepath, row]))
  for (const row of installed) {
    const stem = row.filename.toLowerCase()
    const current = byStem.get(stem)
    const existing = current ? byPath.get(current) : undefined
    if (!existing || row.metaCreateTime > existing.metaCreateTime) byStem.set(stem, row.filepath)
  }
  return {
    rows: installed,
    byStem,
    paths: installed.map((row) => row.filepath),
    names: new Set(installed.map((row) => row.filename.toLowerCase()))
  }
}

/** 把一组依赖串（`Creator.Pkg.1` / `.latest` / `.min3`）匹配到已安装包。 */
function matchInstalledDependencies(
  dependencies: readonly string[],
  index: InstalledIndex
): string[] {
  const matched = matchDependencyFiles([...new Set(dependencies)], index.paths)
  return matched.filter((filePath) => {
    const fileName = filePath.replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? ''
    return index.names.has(fileName.replace(/\.var$/i, ''))
  })
}

/** 自动规则匹配：名称包含（子串，大小写不敏感）/ 路径包含。 */
export function matchDemandRules(
  rules: readonly DemandRule[],
  rows: readonly { filename: string; filepath: string }[]
): string[] {
  const out: string[] = []
  for (const rule of rules) {
    const value = rule.value.trim().toLowerCase()
    if (!value) continue
    for (const row of rows) {
      const target = rule.type === 'path' ? row.filepath.replace(/\\/g, '/') : row.filename
      if (!target.toLowerCase().includes(value)) continue
      const fileName = `${row.filename}.var`
      if (!out.includes(fileName)) out.push(fileName)
    }
  }
  return out
}

/**
 * 把方案展开成磁盘路径 + 依赖闭包。
 *
 * 原版 `DemandService.getPlans` 的四种来源都要算：
 * - 显式选的 VAR（`includeVarNames`）；
 * - 预设（`includePresetPaths` → 预设引用的 VAR 文件名）；
 * - 合集（`includeCollectionIds` → 合集成员）；
 * - 自动规则（`includeAutomaticRules`：名称包含 / 路径包含）。
 * 每一类各有「自动带上依赖」开关，打开时才把该来源的依赖链进 `depend`
 * （或并入 `link-packages`）。依赖只解析一层：依赖的依赖由 VaM 自己递归。
 */
export async function resolveDemandPlanPaths(
  root: string,
  plan: DemandPlanView
): Promise<DemandPlanPaths> {
  const db = getPackageDatabase()
  const [baseRows, depRows, collections] = await Promise.all([
    db.basePackageTable.toArray(),
    db.packageDependencyTable.toArray(),
    plan.collectionIds && plan.collectionIds.length > 0
      ? loadCollections().then((data) => data.collections)
      : Promise.resolve([] as CollectionView[])
  ])
  const index = buildInstalledIndex(baseRows, root)
  const missing: string[] = []

  /** 一组 VAR 文件名 → 已安装路径（找不到的记缺失）。 */
  const pathsOf = (names: readonly string[]): string[] => {
    const out: string[] = []
    for (const name of names) {
      const path = index.byStem.get(name.replace(/\.var$/i, '').toLowerCase())
      if (path) out.push(path)
      else if (!missing.includes(name)) missing.push(name)
    }
    return out
  }

  // 1) 显式 VAR
  const explicitNames = plan.varNames ?? []
  const explicitPaths = pathsOf(explicitNames)

  // 2) 预设：重新解析拿引用（通道给的是预设声明的依赖串，即预设引用的 VAR）；
  //    只有「路径存在但解析失败」时才回落到上次缓存的名字。预设被移除后
  //    缓存不能继续参与解析，否则删掉的预设仍会把包带回来。
  let presetNames: string[] = []
  if (plan.presetPaths && plan.presetPaths.length > 0) {
    const parsed = await resolvePresetReferences(plan.presetPaths)
    if (parsed.dependencies.length > 0) {
      const matched = matchPresetDependencies(
        parsed.dependencies,
        index.rows.map((row) => ({
          fileName: `${row.filename}.var`,
          creator: row.author,
          packageName: row.packageName,
          isLatest: row.isLatest
        }))
      )
      presetNames = matched.files
    } else if (parsed.failed) {
      presetNames = plan.presetVarNames ?? []
    }
  }
  const presetResolvedPaths = pathsOf(presetNames)

  // 3) 合集：成员即 VAR 文件名
  const collectionNames: string[] = []
  for (const id of plan.collectionIds ?? []) {
    const collection = collections.find((item) => item.id === id)
    if (collection) collectionNames.push(...collection.items)
  }
  const collectionPaths = pathsOf(collectionNames)

  // 4) 自动规则
  const ruleNames = matchDemandRules(plan.rules ?? [], index.rows)
  const rulePaths = pathsOf(ruleNames)

  /** 一组包名 → 依赖串（只看一层）。 */
  const depsOf = (names: readonly string[]): string[] => {
    const stems = new Set(names.map((name) => name.replace(/\.var$/i, '').toLowerCase()))
    const out = new Set<string>()
    for (const row of depRows) {
      if (stems.has(row.filename.toLowerCase())) out.add(row.dependency)
    }
    return [...out]
  }

  const varDependencyNames = plan.varDependencyEnabled ? depsOf(explicitNames) : []
  const presetDependencyNames = plan.presetDependencyEnabled ? depsOf(presetNames) : []
  const collectionDependencyNames = plan.collectionDependencyEnabled ? depsOf(collectionNames) : []

  const ownStems = new Set(
    [...explicitNames, ...presetNames, ...collectionNames, ...ruleNames].map((name) =>
      name.replace(/\.var$/i, '').toLowerCase()
    )
  )
  const dependencyPaths: string[] = []
  for (const list of [varDependencyNames, presetDependencyNames, collectionDependencyNames]) {
    for (const path of matchInstalledDependencies(list, index)) {
      const stem = path
        .replace(/\\/g, '/')
        .split('/')
        .pop()!
        .replace(/\.var$/i, '')
        .toLowerCase()
      if (ownStems.has(stem) || dependencyPaths.includes(path)) continue
      dependencyPaths.push(path)
    }
  }

  return {
    varPaths: [
      ...new Set([...explicitPaths, ...presetResolvedPaths, ...collectionPaths, ...rulePaths])
    ],
    dependencyPaths,
    folderPaths: [...new Set(plan.folderPaths ?? [])],
    resolvedVarNames: [
      ...new Set([...explicitNames, ...presetNames, ...collectionNames, ...ruleNames])
    ],
    presetVarNames: presetNames,
    varDependencyNames,
    presetDependencyNames,
    collectionDependencyNames,
    missingVarNames: missing
  }
}

/** 预设文件 → 其引用的 VAR 文件名（与页面「从预设选择」同一口径）。 */
export async function resolvePresetVarNames(
  root: string,
  presetPaths: readonly string[]
): Promise<string[]> {
  if (presetPaths.length === 0) return []
  const [parsed, baseRows] = await Promise.all([
    resolvePresetReferences(presetPaths),
    getPackageDatabase().basePackageTable.toArray()
  ])
  const index = buildInstalledIndex(baseRows, root)
  return matchPresetDependencies(
    parsed.dependencies,
    index.rows.map((row) => ({
      fileName: `${row.filename}.var`,
      creator: row.author,
      packageName: row.packageName,
      isLatest: row.isLatest
    }))
  ).files
}

/**
 * 解析预设引用的包名：走主进程 capsule 会话（与预设页「从预设选择」同一条通道）。
 * 解析失败按「没有引用」处理，由调用方用缓存的 `presetVarNames` 兜底。
 */
async function resolvePresetReferences(
  paths: readonly string[]
): Promise<{ dependencies: string[]; failed: boolean }> {
  let sessionId = ''
  let failed = false
  const dependencies = new Set<string>()
  try {
    const begun = await api.capsule.presetDepsBegin([...paths])
    sessionId = begun?.sessionId ?? ''
    if (!sessionId) return { dependencies: [], failed: true }
    await mapConcurrent(paths, 3, async (filePath) => {
      try {
        const result = await api.capsule.presetDepsGet(sessionId, filePath)
        for (const dependency of result?.dependencies ?? []) dependencies.add(dependency)
      } catch {
        failed = true
      }
    })
  } catch {
    failed = true
  } finally {
    if (sessionId) await api.capsule.presetDepsEnd(sessionId).catch(() => undefined)
  }
  return { dependencies: [...dependencies], failed }
}

/** 方案行 → 视图：把原版的散字段收敛成一个视图对象（缺失字段一律省略）。 */
function demandPlanViewOf(row: DemandPlanRow): DemandPlanView {
  const rules: DemandRule[] = []
  for (const raw of row.includeAutomaticRules ?? []) {
    try {
      const parsed = JSON.parse(raw) as { type?: unknown; value?: unknown }
      if (
        (parsed.type === 'name' || parsed.type === 'path') &&
        typeof parsed.value === 'string' &&
        parsed.value.trim()
      ) {
        rules.push({ type: parsed.type, value: parsed.value })
      }
    } catch {
      // 历史脏数据（裸字符串）按名称规则兜底
      if (raw.trim()) rules.push({ type: 'name', value: raw })
    }
  }
  return {
    id: row.id,
    name: row.name,
    groupId: row.belongGroupId,
    createdAt: row.createdAt,
    type: row.type,
    ...(row.includeVarNames && row.includeVarNames.length > 0
      ? { varNames: row.includeVarNames }
      : {}),
    ...(row.includePresetPaths && row.includePresetPaths.length > 0
      ? { presetPaths: row.includePresetPaths }
      : {}),
    ...(row.includePresetVarNames && row.includePresetVarNames.length > 0
      ? { presetVarNames: row.includePresetVarNames }
      : {}),
    ...(row.includeFolderPaths && row.includeFolderPaths.length > 0
      ? { folderPaths: row.includeFolderPaths }
      : {}),
    ...(row.includeCollectionIds && row.includeCollectionIds.length > 0
      ? { collectionIds: row.includeCollectionIds }
      : {}),
    ...(rules.length > 0 ? { rules } : {}),
    varDependencyEnabled: row.varDependencyEnabled === true,
    presetDependencyEnabled: row.presetDependencyEnabled === true,
    collectionDependencyEnabled: row.collectionDependencyEnabled === true,
    ...(row.includeVarDependencyNames && row.includeVarDependencyNames.length > 0
      ? { varDependencyNames: row.includeVarDependencyNames }
      : {}),
    ...(row.includePresetVarDependencyNames && row.includePresetVarDependencyNames.length > 0
      ? { presetDependencyNames: row.includePresetVarDependencyNames }
      : {}),
    ...(row.includeCollectionVarDependencyNames &&
    row.includeCollectionVarDependencyNames.length > 0
      ? { collectionDependencyNames: row.includeCollectionVarDependencyNames }
      : {})
  }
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
    plans: plans.sort((a, b) => b.createdAt - a.createdAt).map((row) => demandPlanViewOf(row)),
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

/** 方案视图 → `demandPlanTable` 行。批量写入与单条 upsert 共用同一映射。 */
function toDemandPlanRow(plan: DemandPlanView): DemandPlanRow {
  return {
    id: plan.id,
    name: plan.name,
    createdAt: plan.createdAt,
    // 原版方案类型：只引用 VAR 为 manual，多来源合并为 composite
    type:
      (plan.presetPaths?.length ?? 0) +
        (plan.collectionIds?.length ?? 0) +
        (plan.rules?.length ?? 0) >
      0
        ? 'composite'
        : 'manual',
    belongGroupId: plan.groupId,
    ...(plan.varNames && plan.varNames.length > 0 ? { includeVarNames: plan.varNames } : {}),
    ...(plan.presetPaths && plan.presetPaths.length > 0
      ? { includePresetPaths: plan.presetPaths }
      : {}),
    ...(plan.presetVarNames && plan.presetVarNames.length > 0
      ? { includePresetVarNames: plan.presetVarNames }
      : {}),
    ...(plan.folderPaths && plan.folderPaths.length > 0
      ? { includeFolderPaths: plan.folderPaths }
      : {}),
    ...(plan.collectionIds && plan.collectionIds.length > 0
      ? { includeCollectionIds: plan.collectionIds }
      : {}),
    ...(plan.rules && plan.rules.length > 0
      ? { includeAutomaticRules: plan.rules.map((rule) => JSON.stringify(rule)) }
      : {}),
    varDependencyEnabled: plan.varDependencyEnabled === true,
    presetDependencyEnabled: plan.presetDependencyEnabled === true,
    collectionDependencyEnabled: plan.collectionDependencyEnabled === true,
    ...(plan.varDependencyNames && plan.varDependencyNames.length > 0
      ? { includeVarDependencyNames: plan.varDependencyNames }
      : {}),
    ...(plan.presetDependencyNames && plan.presetDependencyNames.length > 0
      ? { includePresetVarDependencyNames: plan.presetDependencyNames }
      : {}),
    ...(plan.collectionDependencyNames && plan.collectionDependencyNames.length > 0
      ? { includeCollectionVarDependencyNames: plan.collectionDependencyNames }
      : {})
  }
}

/**
 * 单条方案落库（详情抽屉用）。
 *
 * 与 `saveDemand` 的整表替换不同，这里只 upsert 目标行，其他方案与分组
 * 完全不动——抽屉里编辑一个方案时不能把其余方案删掉。
 */
export async function upsertDemandPlan(plan: DemandPlanView): Promise<void> {
  const plain: DemandPlanView = JSON.parse(JSON.stringify(plan))
  await getDemandDatabase().demandPlanTable.put(toDemandPlanRow(plain))
}

export async function saveDemand(
  groups: readonly DemandGroupView[],
  plans: readonly DemandPlanView[]
): Promise<void> {
  const db = getDemandDatabase()
  // 页面把 ref/reactive 数组直接传进来；Vue 的 Proxy 不能写进 IndexedDB
  // （DataCloneError）。这里统一过一遍 JSON 深拷贝，落库的永远是纯对象。
  const plainGroups: DemandGroupView[] = JSON.parse(JSON.stringify(groups))
  const plainPlans: DemandPlanView[] = JSON.parse(JSON.stringify(plans))
  const now = Date.now()
  await db.transaction('rw', db.demandGroupTable, db.demandPlanTable, async () => {
    const existingGroups = await db.demandGroupTable.toArray()
    const created = new Map(existingGroups.map((row) => [row.id, row.createdAt]))
    const groupRows: DemandGroupRow[] = plainGroups.map((group) => ({
      id: group.id,
      name: group.name,
      createdAt: created.get(group.id) ?? now
    }))
    if (groupRows.length > 0) await db.demandGroupTable.bulkPut(groupRows)
    const keepGroups = new Set(groupRows.map((row) => row.id))
    for (const row of existingGroups)
      if (!keepGroups.has(row.id)) await db.demandGroupTable.delete(row.id)

    const existingPlans = await db.demandPlanTable.toArray()
    const planRows: DemandPlanRow[] = plainPlans.map(toDemandPlanRow)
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

export interface VarAnnotationView {
  /** 含 `.var` 的文件名 */
  filename: string
  /** 1–5 星；0 表示未评分 */
  rating: number
  /** 标签名（写入 `tagDefinitionTable`，`varAnnotationTable.tags` 存同名 id） */
  tags: string[]
  /** 用户备注（原版标注弹窗「描述」，最多 500 字） */
  description: string
  updatedAt: number
}

const TAG_COLORS = [
  '#18a058',
  '#2080f0',
  '#f0a020',
  '#d03050',
  '#8a2be2',
  '#08979c',
  '#e59837',
  '#7c61d9',
  '#6366f1',
  '#059669'
]

/** 归一标签名：去空白、大小写不敏感去重，保持首次写法。 */
function normalizeTagNames(tags: readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of tags) {
    const name = raw.trim()
    if (!name) continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(name)
  }
  return out
}

async function findAnnotationRow(filename: string): Promise<VarAnnotationRow | undefined> {
  if (!filename) return undefined
  const db = getCollectionDatabase()
  const exact = await db.varAnnotationTable.get(filename)
  if (exact) return exact
  const stem = stemOf(filename)
  if (stem !== filename) {
    const withoutExt = await db.varAnnotationTable.get(stem)
    if (withoutExt) return withoutExt
  }
  const target = stem.toLowerCase()
  const rows = await db.varAnnotationTable.toArray()
  return rows.find((row) => stemOf(row.filename).toLowerCase() === target)
}

/** 读单个包的完整标注；没有记录时返回空标注（评分 0 / 无标签 / 空描述）。 */
export async function loadVarAnnotation(filename: string): Promise<VarAnnotationView> {
  const [row, definitions] = await Promise.all([
    findAnnotationRow(filename),
    getCollectionDatabase().tagDefinitionTable.toArray()
  ])
  const nameById = new Map(definitions.map((definition) => [definition.id, definition.name]))
  return {
    filename,
    rating: row && Number.isFinite(row.rating) && row.rating >= 1 ? row.rating : 0,
    tags: normalizeTagNames(
      (Array.isArray(row?.tags) ? row.tags : []).map((id) => nameById.get(id) ?? id)
    ),
    description: typeof row?.description === 'string' ? row.description : '',
    updatedAt: row?.updatedAt ?? 0
  }
}

/** 全部标签定义（供标注弹窗的快速添加与统计页词云共用）。 */
export async function loadTagDefinitions(): Promise<
  { id: string; name: string; color?: string }[]
> {
  const rows = await getCollectionDatabase().tagDefinitionTable.toArray()
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    ...(row.color ? { color: row.color } : {})
  }))
}

/**
 * 保存一个包的标注（评分 / 标签 / 描述）。
 *
 * 原版标注弹窗的每个字段都立即落库；这里按整体写入，并把新标签登记到
 * `tagDefinitionTable`，让统计页「标签排行」能按定义显示 name/color。
 * 若三项都为空则删除该行，不留下空标注。
 */
export async function saveVarAnnotation(
  filename: string,
  input: { rating?: number; tags?: readonly string[]; description?: string }
): Promise<VarAnnotationView> {
  if (!filename) throw new Error('标注必须指定包文件名')
  const db = getCollectionDatabase()
  const existing = await findAnnotationRow(filename)
  const rawRating = input.rating ?? existing?.rating ?? 0
  const rating =
    Number.isFinite(rawRating) && rawRating > 0
      ? Math.min(5, Math.max(1, Math.round(rawRating)))
      : 0
  const current = input.tags === undefined ? await loadVarAnnotation(filename) : null
  const tags = normalizeTagNames(input.tags ?? current?.tags ?? [])
  const description = (input.description ?? existing?.description ?? '').slice(0, 500)
  const now = Date.now()
  if (existing && stemOf(existing.filename) !== stemOf(filename)) {
    await db.varAnnotationTable.delete(existing.filename)
  }
  if (rating === 0 && tags.length === 0 && description.trim() === '') {
    await db.varAnnotationTable.delete(filename)
    if (stemOf(filename) !== filename) await db.varAnnotationTable.delete(stemOf(filename))
    return { filename, rating: 0, tags: [], description: '', updatedAt: 0 }
  }
  await db.transaction('rw', db.varAnnotationTable, db.tagDefinitionTable, async () => {
    const definitions = await db.tagDefinitionTable.toArray()
    const byId = new Map(definitions.map((definition) => [definition.id, definition]))
    const byName = new Map(
      definitions.map((definition) => [definition.name.toLowerCase(), definition])
    )
    const tagIds: string[] = []
    for (const name of tags) {
      let definition = byName.get(name.toLowerCase())
      if (!definition) {
        let id = name
        if (byId.has(id)) id = `${name}-${now.toString(36)}-${tagIds.length}`
        definition = {
          id,
          name,
          createdAt: now,
          color: TAG_COLORS[byId.size % TAG_COLORS.length]
        }
        await db.tagDefinitionTable.put(definition)
        byId.set(definition.id, definition)
        byName.set(name.toLowerCase(), definition)
      }
      tagIds.push(definition.id)
    }
    await db.varAnnotationTable.put({
      filename,
      rating,
      updatedAt: now,
      ...(tagIds.length > 0 ? { tags: tagIds } : {}),
      ...(description ? { description } : {})
    })
  })
  return { filename, rating, tags, description, updatedAt: now }
}

/** 读单个包的评分；没有记录时返回 0（供 VAR 详情抽屉的星级控件）。 */
export async function loadVarRating(filename: string): Promise<number> {
  if (!filename) return 0
  const row = await findAnnotationRow(filename)
  return row && Number.isFinite(row.rating) ? row.rating : 0
}

/**
 * 写一个包的评分。`rating <= 0` 只清空评分字段，保留标签/描述；
 * 若该行已无任何内容则删除记录。存 0 评分不会进入统计「已评分」。
 */
export async function saveVarRating(filename: string, rating: number): Promise<void> {
  const db = getCollectionDatabase()
  if (!filename) throw new Error('评分必须指定包文件名')
  const existing = await findAnnotationRow(filename)
  const tags = Array.isArray(existing?.tags) ? existing.tags : []
  const description = typeof existing?.description === 'string' ? existing.description : ''
  const clamped =
    Number.isFinite(rating) && rating > 0 ? Math.min(5, Math.max(1, Math.round(rating))) : 0
  if (existing && stemOf(existing.filename) !== stemOf(filename)) {
    await db.varAnnotationTable.delete(existing.filename)
  }
  if (clamped === 0) {
    if (tags.length === 0 && description.trim() === '') {
      await db.varAnnotationTable.delete(filename)
      if (stemOf(filename) !== filename) await db.varAnnotationTable.delete(stemOf(filename))
      return
    }
    await db.varAnnotationTable.put({
      filename,
      rating: 0,
      updatedAt: Date.now(),
      ...(tags.length > 0 ? { tags } : {}),
      ...(description ? { description } : {})
    })
    return
  }
  await db.varAnnotationTable.put({
    filename,
    rating: clamped,
    updatedAt: Date.now(),
    ...(tags.length > 0 ? { tags } : {}),
    ...(description ? { description } : {})
  })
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
  const [packages, pathRows, addonLibraries, dependencies, presets, ratings, tags] =
    await Promise.all([
      packagesDb.basePackageTable.toArray(),
      packagesDb.packagePathTable.toArray(),
      packagesDb.addonLibraryTable.toArray(),
      packagesDb.packageDependencyTable.toArray(),
      presetDb.basePresetTable.toArray(),
      collectionDb.varAnnotationTable.toArray(),
      collectionDb.tagDefinitionTable.toArray()
    ])
  // 动态合集展开复用已读出的包/评分行，不再把两张全量大表各读第二遍。
  const collections = await loadCollections({ packageRows: packages, ratingRows: ratings })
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
