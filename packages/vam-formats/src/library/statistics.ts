import type {
  LibraryCreatorRank,
  LibrarySizeBucket,
  LibrarySizeBucketKey,
  LibraryStats,
  LibraryVarFile,
  LibraryVersionGroup
} from '@vamtidy/contracts'
import { compareVarVersion } from '../var-name'
import { buildDuplicateGroups } from './duplicates'

const SIZE_BUCKETS: ReadonlyArray<{
  key: LibrarySizeBucketKey
  max: number
}> = [
  { key: 'under1mb', max: 1024 * 1024 },
  { key: '1to10mb', max: 10 * 1024 * 1024 },
  { key: '10to100mb', max: 100 * 1024 * 1024 },
  { key: '100to500mb', max: 500 * 1024 * 1024 },
  { key: 'over500mb', max: Number.POSITIVE_INFINITY }
]

export function summarizeVarLibrary(files: readonly LibraryVarFile[]): LibraryStats {
  const groups = buildDuplicateGroups(files, true)
  const duplicateBytes = groups.reduce(
    (total, group) =>
      total +
      group.files.reduce(
        (sum, file) => sum + (file.filePath === group.keeperPath ? 0 : file.size),
        0
      ),
    0
  )
  const creators = new Map<string, LibraryCreatorRank>()
  const buckets = new Map<LibrarySizeBucketKey, LibrarySizeBucket>(
    SIZE_BUCKETS.map(({ key }) => [key, { key, count: 0, size: 0 }])
  )

  for (const file of files) {
    const bucket =
      SIZE_BUCKETS.find(({ max }) => file.size < max) ?? SIZE_BUCKETS[SIZE_BUCKETS.length - 1]
    const target = buckets.get(bucket.key)!
    target.count += 1
    target.size += file.size

    if (!file.packageId) continue
    const creator = creators.get(file.packageId.creator) ?? {
      creator: file.packageId.creator,
      count: 0,
      size: 0
    }
    creator.count += 1
    creator.size += file.size
    creators.set(file.packageId.creator, creator)
  }

  const versionGroups: LibraryVersionGroup[] = groups
    .map((group) => {
      const versions = [...new Set(group.files.map((file) => file.packageId!.version))].sort(
        (a, b) => compareVarVersion(b, a)
      )
      return {
        packageName: group.packageName,
        versions,
        count: group.files.length,
        size: group.files.reduce((sum, file) => sum + file.size, 0)
      }
    })
    .filter((group) => group.versions.length > 1)
    .sort((a, b) => b.versions.length - a.versions.length || b.size - a.size)

  return {
    totalVars: files.length,
    totalSize: files.reduce((sum, file) => sum + file.size, 0),
    creatorCount: creators.size,
    duplicateGroups: groups.length,
    duplicateFiles: groups.reduce((sum, group) => sum + group.files.length - 1, 0),
    duplicateBytes,
    multiVersionGroups: versionGroups.length,
    sizeBuckets: [...buckets.values()],
    topCreators: [...creators.values()].sort(
      (a, b) => b.count - a.count || b.size - a.size || a.creator.localeCompare(b.creator)
    ),
    versionGroups
  }
}

export function calculateLibraryHealth(stats: LibraryStats): number {
  if (stats.totalVars === 0 || stats.totalSize === 0) return 0
  const duplicateRatio = Math.min(1, Math.max(0, stats.duplicateBytes / stats.totalSize))
  return Math.round(100 * (1 - duplicateRatio))
}
