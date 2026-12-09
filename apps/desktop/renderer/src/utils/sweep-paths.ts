/**
 * 清理页的路径与分类纯函数（从 `SweepPage.vue` 抽出，便于单测）。
 *
 * 这些函数原先内联在 4700 行的页面里，只有 E2E 能覆盖到；抽出来后
 * 可以钉住几个容易写错的口径：
 * - `AddonPackages` 可能位于任意库根、层级不定，必须按**目录段**匹配，
 *   不能 `includes('AddonPackages')`（`AddonPackages2` 会误命中）；
 * - Windows 路径大小写不敏感，比较前统一转小写；
 * - 目录筛选用「前缀 + 分隔符」判定，避免 `A/B` 匹配到 `A/BC`。
 */

/** 库根下的 `AddonPackages` 根 + 文件相对它的路径；不在该目录下返回 null。 */
export function addonRootOf(filePath: string): { root: string; rel: string } | null {
  const normalized = filePath.replace(/\//g, '\\')
  const marker = '\\addonpackages\\'
  const index = normalized.toLowerCase().indexOf(marker)
  if (index < 0) return null
  return {
    root: normalized.slice(0, index + marker.length - 1),
    rel: normalized.slice(index + marker.length)
  }
}

/**
 * 目录筛选命中的下标（未命中 -1）。
 *
 * 按「完整目录前缀 + 分隔符」比较，`A/B` 不会匹配 `A/BC`；
 * 大小写不敏感（Windows）。
 */
export function underDir(filePath: string, dirs: readonly string[]): number {
  const target = filePath.replace(/\\/g, '/').toLowerCase()
  for (const [index, dir] of dirs.entries()) {
    const prefix = dir.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    if (prefix && (target === prefix || target.startsWith(`${prefix}/`))) return index
  }
  return -1
}

/** 分类值归一：只认已知分类，其余（含空）一律 `other`。 */
export function normalizeUnusedCategory(
  category: string | undefined,
  known: ReadonlySet<string>
): string {
  const key = (category ?? '').toLowerCase()
  return known.has(key) ? key : 'other'
}

/**
 * 目录展示名：`<库根名> / <AddonPackages 下相对路径>`。
 *
 * `folder` 必须是 `AddonPackages` 下的**目录**；用占位文件名复用
 * `addonRootOf` 的解析。解析不出来时原样返回（例如散落在库根外的目录）。
 *
 * 注意 `AddonPackages` 自身：占位文件解析出的 `root` 正好等于该目录，
 * 此时相对路径为空、`gameRoot` 需从 `root` 的上层取——早期实现直接从
 * `folder.slice(0, folder.length - root.length)` 算，长度相减为 0 就丢了库根，
 * 显示成裸的「AddonPackages」。
 */
export function folderLabel(folder: string, rootNameOf: (path: string) => string): string {
  const normalized = folder.replace(/\//g, '\\').replace(/\\+$/, '')
  const found = addonRootOf(`${normalized}\\placeholder.var`)
  if (!found) return folder

  const addonRoot = found.root
  const isAddonRootItself = normalized.toLowerCase() === addonRoot.toLowerCase()
  // AddonPackages 自身：库根是它的上一层；子目录：库根是 AddonPackages 的上一层
  const gameRoot = addonRoot.slice(0, Math.max(0, addonRoot.lastIndexOf('\\')))
  const rel = isAddonRootItself
    ? ''
    : normalized.slice(addonRoot.length).replace(/^\\+/, '')
  const prefix = gameRoot ? `${rootNameOf(gameRoot)} / ` : ''
  return `${prefix}${rel || 'AddonPackages'}`
}
