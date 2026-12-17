import { joinRoot, normalizeWindowsPath, sameWindowsPath } from './path'

/**
 * 库目录路径解析（原版 `AddonLibraryService` 的“选目录 → 资源库”口径）。
 *
 * 原版 1.2.2 的 `addonLibraryTable.path` 指向 **AddonPackages 目录本身**，
 * 用户在选择器里直接选它（实测默认库 `F:\VAM\AddonPackages`）。
 * 本仓的库根模型是“游戏目录”（`gameRoots`，`<root>\AddonPackages` 才是包目录），
 * 为了同时接受两种选择，这里统一折算：
 *
 * - 选中的就是 `...\AddonPackages` → 库根取其父目录；
 * - 其它目录 → 视为游戏目录，包目录 = `<picked>\AddonPackages`。
 */
export interface LibraryPathInfo {
  /** 库根（本仓 `gameRoots` 里的值，反斜杠结尾已去掉）。 */
  root: string
  /** 包目录（原版卡片上展示、打开、计数的路径）。 */
  addonPath: string
}

export type LibraryOverlap = 'duplicate' | 'child' | 'parent' | null

const ADDON_DIR = /^addonpackages$/i

function baseNameOf(path: string): string {
  const parts = normalizeWindowsPath(path).split('\\').filter(Boolean)
  return parts[parts.length - 1] ?? ''
}

function parentOf(path: string): string {
  const normalized = normalizeWindowsPath(path)
  const index = normalized.lastIndexOf('\\')
  const parent = index > 0 ? normalized.slice(0, index) : normalized
  // 盘符根（`D:\AddonPackages` → `D:`）保留反斜杠：裸 `D:` 在 path.resolve
  // 里是“D 盘当前目录”，会让主进程路径守卫指向意外位置。
  return /^[A-Za-z]:$/.test(parent) ? `${parent}\\` : parent
}

/** 选中目录 → `{ root, addonPath }`（大小写与分隔符归一，但保留原写法）。 */
export function resolveLibraryRoot(picked: string): LibraryPathInfo {
  const normalized = normalizeWindowsPath(picked.trim())
  if (ADDON_DIR.test(baseNameOf(normalized))) {
    const parent = parentOf(normalized)
    return { root: parent, addonPath: normalized }
  }
  return { root: normalized, addonPath: joinRoot(normalized, 'AddonPackages') }
}

/** `child` 是否是 `parent` 的严格子目录（按路径段比较，大小写不敏感）。 */
export function isStrictlyUnder(parent: string, child: string): boolean {
  const base = normalizeWindowsPath(parent).toLowerCase()
  const target = normalizeWindowsPath(child).toLowerCase()
  if (!base || base === target) return false
  return target.startsWith(`${base}\\`)
}

/**
 * 与已有库的关系（原版 `checkAddBySubDir` + 判重）。
 *
 * - `duplicate`：同一个目录（库根或包目录相同，原版提示“这个路径已经被设置过了”）；
 * - `child`：新库是已有库的子目录（原版提示“不能添加其他资源库的子目录”）；
 * - `parent`：新库包含了已有库（本仓补的对称检查，避免前缀统计重复）。
 */
export function libraryOverlap(
  candidate: LibraryPathInfo,
  existing: readonly LibraryPathInfo[]
): LibraryOverlap {
  for (const item of existing) {
    if (
      sameWindowsPath(item.root, candidate.root) ||
      sameWindowsPath(item.addonPath, candidate.addonPath)
    ) {
      return 'duplicate'
    }
    if (
      isStrictlyUnder(item.root, candidate.root) ||
      isStrictlyUnder(item.addonPath, candidate.addonPath)
    ) {
      return 'child'
    }
    if (
      isStrictlyUnder(candidate.root, item.root) ||
      isStrictlyUnder(candidate.addonPath, item.addonPath)
    ) {
      return 'parent'
    }
  }
  return null
}
