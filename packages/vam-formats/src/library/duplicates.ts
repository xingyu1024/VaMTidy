import type { DuplicateGroup, LibraryVarFile, VarPackageId } from '@vamtidy/contracts'
import { compareVarVersion } from '../var-name'

export function varPackageKey(id: VarPackageId, includeVersion = true): string {
  const parts = [id.creator.toLowerCase(), id.packageName.toLowerCase()]
  if (includeVersion) parts.push(id.version)
  return parts.join('::')
}

function compareCandidates(a: LibraryVarFile, b: LibraryVarFile): number {
  const left = a.packageId
  const right = b.packageId
  if (!left || !right) return a.filePath.localeCompare(b.filePath)
  const versionOrder = compareVarVersion(right.version, left.version)
  if (versionOrder !== 0) return versionOrder
  if (left.isLatest !== right.isLatest) return left.isLatest ? -1 : 1
  return a.filePath.localeCompare(b.filePath)
}

export function buildDuplicateGroups(
  files: readonly LibraryVarFile[],
  includeOldVersions: boolean
): DuplicateGroup[] {
  const grouped = new Map<string, LibraryVarFile[]>()
  for (const file of files) {
    if (!file.packageId || file.isSymlink) continue
    const key = varPackageKey(file.packageId, !includeOldVersions)
    const bucket = grouped.get(key)
    if (bucket) bucket.push(file)
    else grouped.set(key, [file])
  }

  const groups: DuplicateGroup[] = []
  for (const [key, candidates] of grouped) {
    if (candidates.length < 2) continue
    const sorted = [...candidates].sort(compareCandidates)
    const first = sorted[0].packageId!
    const hash = sorted[0].hash
    const identical = Boolean(hash && sorted.every((file) => file.hash === hash))
    groups.push({
      id: key,
      packageName: `${first.creator}.${first.packageName}`,
      type: identical ? 'identical' : 'conflict',
      files: sorted,
      keeperPath: sorted[0].filePath
    })
  }

  return groups.sort((a, b) => a.packageName.localeCompare(b.packageName))
}

/**
 * 组类型（原版 `duplicateGroupType`）：
 * 1. 所有文件都有哈希且全等 → identical；
 * 2. 否则若所有文件大小都 >0 且极差 ≤ 容差字节数 → identical；
 * 3. 其余 → conflict。
 */
export function duplicateGroupType(
  files: readonly LibraryVarFile[],
  toleranceBytes = 0
): DuplicateGroup['type'] {
  const hashes = files.map((file) => file.hash)
  const known = hashes.filter((hash): hash is string => Boolean(hash))
  if (known.length === hashes.length && known.length > 0) {
    if (known.every((hash) => hash === known[0])) return 'identical'
  }
  const sizes = files.map((file) => file.size).filter((size) => size > 0)
  if (sizes.length === files.length) {
    if (Math.max(...sizes) - Math.min(...sizes) <= toleranceBytes) return 'identical'
  }
  return 'conflict'
}

/** 按体积容差重算所有组类型（哈希全等优先；否则按大小极差判定）。 */
export function applyDuplicateTolerance(
  groups: readonly DuplicateGroup[],
  toleranceBytes: number
): DuplicateGroup[] {
  return groups.map((group) => ({
    ...group,
    type: duplicateGroupType(group.files, Math.max(0, toleranceBytes))
  }))
}

export function setDuplicateKeeper(group: DuplicateGroup, keeperPath: string): DuplicateGroup {
  if (!group.files.some((file) => file.filePath === keeperPath)) {
    throw new Error('保留项必须属于当前重复组')
  }
  return { ...group, keeperPath }
}

/**
 * 自动选择后由「保留路径」反推待删路径（1.2.2 `auto-select` 语义）：
 * 只有拿到保留项的组才参与，冲突组未开启时整组不动。
 */
export function duplicateDeletionPathsFromKeepers(
  groups: readonly DuplicateGroup[],
  keeperPaths: readonly string[]
): string[] {
  const keep = new Set(keeperPaths)
  const paths = new Set<string>()
  for (const group of groups) {
    if (!group.files.some((file) => keep.has(file.filePath))) continue
    for (const file of group.files) if (!keep.has(file.filePath)) paths.add(file.filePath)
  }
  return [...paths]
}

/** 删除后不得让某个包一个版本都不剩（重复页「检查依赖」开关）。 */
export function assertDuplicateDeletionDependencies(
  paths: readonly string[],
  allFiles: readonly LibraryVarFile[]
): void {
  const deleted = new Set(paths)
  const remaining = new Map<string, number>()
  for (const file of allFiles) {
    if (!file.packageId || deleted.has(file.filePath)) continue
    const key = varPackageKey(file.packageId, false)
    remaining.set(key, (remaining.get(key) ?? 0) + 1)
  }
  for (const path of paths) {
    const file = allFiles.find((candidate) => candidate.filePath === path)
    if (!file?.packageId) continue
    const key = varPackageKey(file.packageId, false)
    if ((remaining.get(key) ?? 0) === 0) {
      throw new Error(`删除后会缺失依赖包：${file.packageId.creator}.${file.packageId.packageName}`)
    }
  }
}

export function collectDuplicateDeletionPaths(
  groups: readonly DuplicateGroup[],
  selectedIds: readonly string[],
  allFiles: readonly LibraryVarFile[] = groups.flatMap((group) => group.files),
  checkDependencies = false
): string[] {
  const selected = new Set(selectedIds)
  const paths: string[] = []
  for (const group of groups) {
    if (!selected.has(group.id)) continue
    if (!group.files.some((file) => file.filePath === group.keeperPath)) {
      throw new Error(`重复组 ${group.packageName} 的保留项无效`)
    }
    for (const file of group.files) {
      if (file.filePath !== group.keeperPath) paths.push(file.filePath)
    }
  }

  if (checkDependencies) assertDuplicateDeletionDependencies(paths, allFiles)

  return [...new Set(paths)]
}
