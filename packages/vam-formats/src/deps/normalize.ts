import { parseVarFileName } from '../var-name'

function baseName(value: string): string {
  const normalized = value.replace(/\s+/g, '')
  const index = normalized.lastIndexOf('.')
  return index === -1 ? normalized : normalized.slice(0, index)
}

export function getVarPackageBaseName(filePath: string): string {
  const parsed = parseVarFileName(filePath)
  if (parsed) return `${parsed.creator}.${parsed.packageName}`
  const fileName = filePath.replace(/\\/g, '/').split('/').pop() ?? filePath
  return fileName.replace(/\.var$/i, '').replace(/(?:\.(?:\d+|latest|min\d+))+$/i, '')
}

/**
 * 预设声明的依赖包名是否命中某个 VAR 文件名（不含 `.var`）。
 *
 * 逐条对齐 1.2.2 `BasePackageService.isDependencyMatch`：
 * - 两边都必须是 `Creator.Package.Version` 三段式，否则退化为全等比较；
 * - 依赖版本为 `latest` 或 `minN` 时只比较 `Creator.Package`；
 * - 显式版本要求全等（`Pkg.1` 不会命中已装的 `Pkg.2`）。
 */
export function isDependencyMatch(dependency: string, filename: string): boolean {
  const dependencyParts = dependency.split('.')
  const filenameParts = filename.split('.')
  if (dependencyParts.length !== 3 || filenameParts.length !== 3) return dependency === filename
  const version = dependencyParts[2]
  if (version === 'latest' || version.startsWith('min')) {
    return dependencyParts[0] === filenameParts[0] && dependencyParts[1] === filenameParts[1]
  }
  return dependency === filename
}

export function normalizeDependencies(
  dependencies: Iterable<string>,
  selfFilePath?: string
): string[] {
  const unique = new Map<string, string>()
  for (const dependency of dependencies) {
    const value = dependency.replace(/\s+/g, '')
    if (!value) continue
    const key = value.toLowerCase()
    if (!unique.has(key)) unique.set(key, value)
  }

  const self = selfFilePath ? getVarPackageBaseName(selfFilePath).toLowerCase() : ''
  const groups = new Map<string, string[]>()
  for (const value of unique.values()) {
    if (self && baseName(value).toLowerCase() === self) continue
    const key = baseName(value).toLowerCase()
    const group = groups.get(key) ?? []
    group.push(value)
    groups.set(key, group)
  }

  const normalized: string[] = []
  for (const group of groups.values()) {
    const hasFlexibleVersion = group.some((value) => /\.(latest|min\d+)$/i.test(value))
    normalized.push(
      ...(hasFlexibleVersion ? group.filter((value) => !/\.\d+$/i.test(value)) : group)
    )
  }

  return normalized.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
}
