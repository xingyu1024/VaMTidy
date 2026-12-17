import { dependencyPackageBaseName } from './preset-dependencies'

/**
 * Var 文件页的纯筛选逻辑（合集 / 用户偏好 / 异常 / 类型 / 目录 / 关键字）。
 *
 * 抽成纯函数是为了能单测组合条件；页面只负责把 `.fav` / `.hide` 标记、
 * 合集成员和目录树读成 Set。
 */

export type FavoriteFilter = 'all' | 'favorite' | 'notFavorite'
export type HiddenFilter = 'all' | 'hidden' | 'visible'

export interface VarFilterRow {
  fileName: string
  creator: string
  packageName: string
  filePath: string
  /**
   * 展示分类（`外观/服饰/发型/场景/插件/姿势/资产/其他`）。
   * 原版「筛选类型」筛的就是这个标签，不是 `contentTypes` 里的
   * `Custom` / `Saves` 这类顶层词。缺省视为「其他」。
   */
  category?: string
  parsingStatus: string
}

export interface VarFilterOptions {
  keyword: string
  /** AddonPackages 相对目录；空串表示全部 */
  dir: string
  /** 由 filePath 求相对目录，页面传入 `relDir` */
  dirOf: (filePath: string) => string
  /** 当前合集成员；null 表示不按合集筛选 */
  collectionItems: ReadonlySet<string> | null
  favoriteFilter: FavoriteFilter
  hiddenFilter: HiddenFilter
  /** `parsingStatus !== 'Normal'` 视为异常包 */
  abnormalOnly: boolean
  /** 为空表示不限类型；多个分类取并集（原版「筛选类型」7 项） */
  categories: readonly string[]
  /** 排除分类：命中任一即排除（原版「排除类型」多选） */
  excludeCategories?: readonly string[]
  favorites: ReadonlySet<string>
  hidden: ReadonlySet<string>
}

export function filterVarRows<T extends VarFilterRow>(
  rows: readonly T[],
  options: VarFilterOptions
): T[] {
  // 单趟过滤：原实现每个条件都复制一次全量数组（最多 8 趟 + 关键字），
  // 大库筛选时分配远多于结果集；这里只复制最终命中的行。
  const members = options.collectionItems
  const favorites = options.favorites
  const hidden = options.hidden
  const categories = options.categories.length > 0 ? new Set(options.categories) : null
  const excluded =
    options.excludeCategories && options.excludeCategories.length > 0
      ? new Set(options.excludeCategories)
      : null
  const prefix = options.dir
  const keyword = options.keyword.trim().toLowerCase()
  const favoriteMode = options.favoriteFilter
  const hiddenMode = options.hiddenFilter
  const out: T[] = []
  for (const row of rows) {
    if (members) {
      // 动态合集成员落的是包名主干（不带 `.var`），静态成员带 `.var`；两边都认
      const name = row.fileName
      if (!members.has(name) && !members.has(name.replace(/\.var$/i, ''))) continue
    }
    if (favoriteMode === 'favorite' && !favorites.has(row.fileName)) continue
    if (favoriteMode === 'notFavorite' && favorites.has(row.fileName)) continue
    if (hiddenMode === 'hidden' && !hidden.has(row.fileName)) continue
    if (hiddenMode === 'visible' && hidden.has(row.fileName)) continue
    if (options.abnormalOnly && row.parsingStatus === 'Normal') continue
    const category = row.category ?? 'other'
    if (categories && !categories.has(category)) continue
    if (excluded && excluded.has(category)) continue
    if (prefix) {
      const dir = options.dirOf(row.filePath)
      if (dir !== prefix && !dir.startsWith(`${prefix}/`)) continue
    }
    if (
      keyword &&
      !row.fileName.toLowerCase().includes(keyword) &&
      !row.creator.toLowerCase().includes(keyword) &&
      !row.packageName.toLowerCase().includes(keyword)
    ) {
      continue
    }
    out.push(row)
  }
  return out
}

export interface PresetPackageRow {
  fileName: string
  creator: string
  packageName: string
  isLatest: boolean
}

/**
 * 把预设依赖名匹配到库内包（按 `creator.packageName`，忽略版本）。
 *
 * 同一 base 有多个版本时优先 `isLatest`，否则取输入顺序中的第一个；这样
 * 「从预设选择」不会把同一包的所有旧版本一起选中。
 */
export function matchPresetDependencies<T extends PresetPackageRow>(
  dependencies: readonly string[],
  packages: readonly T[]
): { files: string[]; missing: string[] } {
  const byBase = new Map<string, T[]>()
  for (const pkg of packages) {
    const key = `${pkg.creator}.${pkg.packageName}`.toLowerCase()
    const list = byBase.get(key) ?? []
    list.push(pkg)
    byBase.set(key, list)
  }
  const files = new Set<string>()
  const missing = new Set<string>()
  for (const dependency of dependencies) {
    const key = dependencyPackageBaseName(dependency)
    const candidates = byBase.get(key)
    if (!candidates || candidates.length === 0) {
      missing.add(dependency)
      continue
    }
    const picked = candidates.find((pkg) => pkg.isLatest) ?? candidates[0]
    files.add(picked.fileName)
  }
  return { files: [...files], missing: [...missing] }
}

/**
 * 依赖闭包：从选中的包出发，按 `getDependencies` 逐层匹配库内最新版本。
 *
 * `getDependencies` 由页面注入（生产走 `queryPackageDependencies`，单测传
 * 内存 Map），这样纯逻辑不需要碰 Dexie。缺失依赖按名字去重计数，不阻断导出。
 */
export async function expandDependencyFiles<T extends PresetPackageRow>(
  initial: readonly string[],
  packages: readonly T[],
  getDependencies: (fileNames: readonly string[]) => Promise<Map<string, string[]>>
): Promise<{ files: string[]; missing: number }> {
  const all = new Set(initial)
  let frontier = [...initial]
  const missing = new Set<string>()
  while (frontier.length > 0) {
    const depsMap = await getDependencies(frontier)
    const matched = matchPresetDependencies([...depsMap.values()].flat(), packages)
    const next: string[] = []
    for (const filename of matched.files) {
      if (all.has(filename)) continue
      all.add(filename)
      next.push(filename)
    }
    for (const dependency of matched.missing) missing.add(dependency)
    frontier = next
  }
  return { files: [...all], missing: missing.size }
}
