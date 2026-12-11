import type { PackageRecord } from '../db/repositories'

/**
 * 「检索缺失依赖」的纯函数层（对齐 vambox 1.2.2 的 `MissingDependencies` 组件族）。
 *
 * 原版行为（`assets/index-Bvc58wix.js` 实测）：
 * - 扫描范围内的每个包，从 `packageDependencyTable` 取依赖串；
 * - 每条依赖走 `BasePackageService.getPackageByDependencyName`：
 *   按 `.` 切成 3 段 → `[作者, 包名, 版本]`；
 *   - 版本 `latest` → 同作者+包名的**任意**已安装版本都算满足；
 *   - 版本 `minN` → 已安装最高版本 ≥ N 才算满足；
 *   - 其他 → 必须是**同名文件**（`Acme.Pkg.5.var`），装了 `Pkg.6` 不算满足；
 * - 查不到包、或包在索引里没有路径 → 记为缺失。
 *
 * 本仓此前的实现只按「包名主干」比对，把 `Acme.Pkg.5` 判成已拥有（只要装了
 * 任意版本），会漏报真正缺失的旧版本依赖。这里按原版语义重写。
 */

/** 依赖串解析结果。`null` 表示无法按 `作者.包名.版本` 解读。 */
export interface DependencySpec {
  author: string
  packageName: string
  /** 版本段原文（`12` / `latest` / `min30`） */
  raw: string
  kind: 'exact' | 'latest' | 'min'
  /** `exact` / `min` 的数字版本；`latest` 为 null */
  version: number | null
}

const VAR_SUFFIX = /\.var$/i

/** `Acme.Pkg.12` / `Acme.Pkg.latest` / `Acme.Pkg.min30` → 规格；其他形态返回 null。 */
export function parseDependencySpec(dependency: string): DependencySpec | null {
  const value = dependency.trim().replace(VAR_SUFFIX, '').trim()
  const parts = value.split('.')
  if (parts.length !== 3) return null
  const [author, packageName, raw] = parts
  if (!author || !packageName || !raw) return null
  if (/^latest$/i.test(raw)) {
    return { author, packageName, raw, kind: 'latest', version: null }
  }
  const min = /^min(\d+)$/i.exec(raw)
  if (min) {
    return { author, packageName, raw, kind: 'min', version: Number(min[1]) }
  }
  if (/^\d+$/.test(raw)) {
    return { author, packageName, raw, kind: 'exact', version: Number(raw) }
  }
  return null
}

/** 已安装包索引：按 `作者.包名` 归组版本，并保留全量文件名（精确版本用）。 */
export interface InstalledIndex {
  byPackage: Map<string, { maxVersion: number | null }>
  byFileName: Set<string>
}

export function buildInstalledIndex(packages: readonly PackageRecord[]): InstalledIndex {
  const byPackage = new Map<string, { maxVersion: number | null }>()
  const byFileName = new Set<string>()
  for (const pkg of packages) {
    const key = `${pkg.creator}.${pkg.packageName}`.toLowerCase()
    const version = Number(pkg.version)
    const entry = byPackage.get(key)
    const numeric = Number.isFinite(version) ? version : null
    if (!entry) {
      byPackage.set(key, { maxVersion: numeric })
    } else if (numeric !== null && (entry.maxVersion === null || numeric > entry.maxVersion)) {
      entry.maxVersion = numeric
    }
    byFileName.add(pkg.fileName.toLowerCase())
  }
  return { byPackage, byFileName }
}

/**
 * 单条依赖是否已被库内满足（原版 `getPackageByDependencyName` + 路径存在性）。
 *
 * 非 `作者.包名.版本` 形态的依赖退回「同名文件是否存在」——原版这类一律判缺失，
 * 会把包名里带点的合法依赖误报成缺失，这里不跟随（D-62）。
 */
export function isDependencyInstalled(dependency: string, index: InstalledIndex): boolean {
  const spec = parseDependencySpec(dependency)
  if (!spec) {
    const exact = dependency.replace(VAR_SUFFIX, '').trim().toLowerCase()
    return index.byFileName.has(`${exact}.var`)
  }
  if (spec.kind === 'exact') {
    const fileName = `${spec.author}.${spec.packageName}.${spec.raw}.var`.toLowerCase()
    return index.byFileName.has(fileName)
  }
  const entry = index.byPackage.get(`${spec.author}.${spec.packageName}`.toLowerCase())
  if (!entry) return false
  if (spec.kind === 'min') {
    return entry.maxVersion !== null && entry.maxVersion >= (spec.version ?? 0)
  }
  // latest：同包存在任意版本即满足（原版取同包最新一条并校验路径存在）
  return true
}

export interface MissingPackageRow {
  /** 含 `.var` 的文件名（本仓展示口径，与 Var 文件页一致） */
  fileName: string
  /** 不含 `.var` 的文件名（依赖表主键口径） */
  stem: string
  filePath: string
  /** 展示分类（`looks`/`clothes`/… 或 `other`） */
  category: string
  /** 该包缺失的依赖串（升序） */
  missingDeps: string[]
  /** 缩略图 data URL，懒加载后回填 */
  thumbnail: string
  /** 原始索引行：详情抽屉要用作者/版本/大小/解析状态等字段 */
  record: PackageRecord
}

export interface ScanCandidate {
  record: PackageRecord
  dependencies: readonly string[]
}

/**
 * 逐包比对依赖，返回「存在缺失依赖」的行。
 *
 * 与原版一致：结果按缺失数量降序、文件名升序；没有任何缺失的包不返回。
 */
export function collectMissingPackages(
  candidates: readonly ScanCandidate[],
  installed: InstalledIndex
): MissingPackageRow[] {
  const rows: MissingPackageRow[] = []
  for (const { record, dependencies } of candidates) {
    const missing = new Set<string>()
    for (const dependency of dependencies) {
      if (!isDependencyInstalled(dependency, installed)) missing.add(dependency)
    }
    if (missing.size === 0) continue
    rows.push({
      fileName: record.fileName,
      stem: record.fileName.replace(VAR_SUFFIX, ''),
      filePath: record.filePath,
      category: record.category || 'other',
      missingDeps: [...missing].sort((a, b) => a.localeCompare(b)),
      thumbnail: '',
      record
    })
  }
  rows.sort(
    (a, b) => b.missingDeps.length - a.missingDeps.length || a.fileName.localeCompare(b.fileName)
  )
  return rows
}

/** 选中行的不重复缺失依赖（原版 `allMissingDepsFromSelected`，保持首次出现顺序）。 */
export function uniqueMissingDeps(
  rows: readonly MissingPackageRow[],
  selectedPaths: ReadonlySet<string>
): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const row of rows) {
    if (!selectedPaths.has(row.filePath)) continue
    for (const dependency of row.missingDeps) {
      if (seen.has(dependency)) continue
      seen.add(dependency)
      out.push(dependency)
    }
  }
  return out
}

export interface MissingFilter {
  /** 已应用的搜索词（原版是弹窗确认后才生效，不是边输边筛） */
  searchText?: string
  /** 选中的类型（本仓 8 分类枚举） */
  categories?: readonly string[]
  /** 选中的目录前缀（绝对路径，`AddonPackages` 下的节点 key） */
  folders?: readonly string[]
}

/** 原版筛选顺序：包名搜索 → 类型多选 → 目录前缀（任一命中即可）。 */
export function filterMissingRows(
  rows: readonly MissingPackageRow[],
  filter: MissingFilter
): MissingPackageRow[] {
  let result = [...rows]
  const keyword = filter.searchText?.trim().toLowerCase()
  if (keyword) {
    result = result.filter((row) => row.fileName.toLowerCase().includes(keyword))
  }
  if (filter.categories && filter.categories.length > 0) {
    const wanted = new Set(filter.categories)
    result = result.filter((row) => wanted.has(row.category))
  }
  if (filter.folders && filter.folders.length > 0) {
    const prefixes = filter.folders.map((folder) => `${folder.replace(/[\\/]+$/, '')}\\`)
    result = result.filter((row) => {
      const normalized = row.filePath.replace(/\//g, '\\')
      return prefixes.some((prefix) => normalized.toLowerCase().startsWith(prefix.toLowerCase()))
    })
  }
  return result
}

export interface FolderNode {
  label: string
  key: string
  children?: FolderNode[]
}

/**
 * 扫描结果按库根的 `AddonPackages` 目录聚合成树（原版「筛选目录」下拉）。
 *
 * 原版对每个库目录调 `readDirectoryTree` 拿磁盘树，节点 key 是**绝对目录路径**，
 * 筛选时按 `filepath.startsWith(key + '\\')` 判断。这里从结果集推导：只出现
 * 「含命中包」的目录，key 同样是绝对路径，筛选语义一致且不必多一次 IPC。
 * 多个库根会各自成为一棵顶层树。
 */
export function buildFolderTree(rows: readonly MissingPackageRow[]): FolderNode[] {
  const rootNodes: FolderNode[] = []
  const index = new Map<string, FolderNode>()

  const ensure = (absoluteDir: string): FolderNode | null => {
    const lower = absoluteDir.toLowerCase()
    const existing = index.get(lower)
    if (existing) return existing
    const segments = absoluteDir.split('\\')
    const label = segments[segments.length - 1]
    const node: FolderNode = { label, key: absoluteDir }
    index.set(lower, node)
    // 顶层：目录名就是 AddonPackages 本身，不单独成节点
    if (/^addonpackages$/i.test(label)) return node
    const parent = ensure(segments.slice(0, -1).join('\\'))
    if (parent && !/^addonpackages$/i.test(parent.label)) {
      parent.children = parent.children ?? []
      parent.children.push(node)
    } else {
      rootNodes.push(node)
    }
    return node
  }

  for (const row of rows) {
    const normalized = row.filePath.replace(/\//g, '\\')
    const markerIndex = normalized.toLowerCase().lastIndexOf('addonpackages\\')
    if (markerIndex === -1) continue
    const rootPrefix = normalized.slice(0, markerIndex + 'addonpackages'.length)
    const dir = normalized.slice(0, normalized.lastIndexOf('\\'))
    if (dir.toLowerCase() === rootPrefix.toLowerCase()) continue
    const relative = dir.slice(rootPrefix.length + 1)
    if (!relative) continue
    const parts = relative.split('\\')
    for (let i = 1; i <= parts.length; i += 1) {
      ensure(`${rootPrefix}\\${parts.slice(0, i).join('\\')}`)
    }
  }

  const sortNodes = (nodes: FolderNode[]): void => {
    nodes.sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'))
    for (const node of nodes) if (node.children) sortNodes(node.children)
  }
  sortNodes(rootNodes)
  return rootNodes
}

/** 取 `AddonPackages\` 之后的相对路径（原版 `getRelativePath`）。 */
export function relativeAddonPath(filePath: string): string {
  const marker = 'addonpackages'
  const normalized = filePath.replace(/\//g, '\\')
  const index = normalized.toLowerCase().indexOf(marker)
  if (index === -1) return normalized
  return normalized.slice(index + marker.length + 1)
}

/** 导出文件名里的时间戳：`YYYYMMDD-HHmmss`（原版 `formatDate`）。 */
export function formatStamp(date = new Date()): string {
  const pad = (value: number): string => value.toString().padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours()
  )}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

/** 导出文件名里的包名片段（原版 `safeFilenameSegment`）。 */
export function safeFilenameSegment(value: string): string {
  return value.replace(/[/\\?%*:|"<>]/g, '_')
}

function escapeCsvField(value: string): string {
  if (value.includes(',') || value.includes('"') || value.includes('\n')) {
    return `"${value.replace(/"/g, '""')}"`
  }
  return value
}

/** 单个包的缺失依赖 TXT（原版 `buildModalMissingDepsTxtContent`）。 */
export function buildModalTxtContent(row: MissingPackageRow, now = new Date()): string {
  const lines: string[] = []
  lines.push('缺失依赖列表（单个包）')
  lines.push(`导出时间: ${now.toLocaleString()}`)
  lines.push('')
  lines.push(`包名: ${row.fileName}`)
  lines.push(`路径: ${row.filePath}`)
  lines.push(`类型: ${row.category}`)
  lines.push(`缺失 ${row.missingDeps.length} 个依赖:`)
  lines.push('')
  for (const dependency of row.missingDeps) lines.push(dependency)
  return lines.join('\n')
}

/** 单个包的缺失依赖 CSV（原版只有一列「依赖名称」，带 BOM）。 */
export function buildModalCsvContent(row: MissingPackageRow): string {
  return `\uFEFF${['依赖名称', ...row.missingDeps.map(escapeCsvField)].join('\n')}`
}

/** 批量导出 TXT（原版 `buildBulkExportTxtContent`）。 */
export function buildBulkTxtContent(
  rows: readonly MissingPackageRow[],
  unique: readonly string[],
  now = new Date()
): string {
  const lines: string[] = []
  lines.push('缺失依赖导出列表')
  lines.push(`导出时间: ${now.toLocaleString()}`)
  lines.push(`共选择 ${rows.length} 个包，${unique.length} 个不重复的缺失依赖`)
  lines.push('')
  for (const row of rows) {
    lines.push(`--- ${row.fileName} ---`)
    lines.push(`路径: ${row.filePath}`)
    lines.push(`缺失 ${row.missingDeps.length} 个依赖:`)
    for (const dependency of row.missingDeps) lines.push(dependency)
    lines.push('')
  }
  lines.push('===========================')
  lines.push('所有不重复的缺失依赖名称:')
  for (const dependency of unique) lines.push(dependency)
  return lines.join('\n')
}

/** 批量导出 CSV（原版表头固定 5 列，依赖列表用 `; ` 连接）。 */
export function buildBulkCsvContent(rows: readonly MissingPackageRow[]): string {
  const header = '包名,文件路径,类型,缺失依赖数量,缺失依赖列表'
  const body = rows.map((row) =>
    [
      escapeCsvField(row.fileName),
      escapeCsvField(row.filePath),
      escapeCsvField(row.category),
      String(row.missingDeps.length),
      escapeCsvField(row.missingDeps.join('; '))
    ].join(',')
  )
  return `\uFEFF${[header, ...body].join('\n')}`
}
