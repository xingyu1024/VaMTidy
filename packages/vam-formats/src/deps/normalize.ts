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
  return fileName
    .replace(/\.var$/i, '')
    .replace(/(?:\.(?:\d+|latest|min\d+))+$/i, '')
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
    const hasFlexibleVersion = group.some((value) =>
      /\.(latest|min\d+)$/i.test(value)
    )
    normalized.push(...(hasFlexibleVersion ? group.filter((value) => !/\.\d+$/i.test(value)) : group))
  }

  return normalized.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
}
