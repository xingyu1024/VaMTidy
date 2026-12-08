import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type {
  DirDetailEntry,
  DuplicateGroup,
  LibraryScanOptions,
  LibraryScanResult,
  LibraryStats
} from '@vamtidy/contracts'
import { buildDuplicateGroups, summarizeVarLibrary } from '@vamtidy/vam-formats'
import { api } from '../api'
import { scanLibraryRoots, type LibraryScanProgress } from '../utils/library-scan'
import { recordLibrarySnapshot } from '../db/repositories'

export const useLibraryStore = defineStore('library', () => {
  const result = ref<LibraryScanResult | null>(null)
  const scanning = ref(false)
  const progress = ref<LibraryScanProgress>({
    phase: 'discovering',
    done: 0,
    total: null,
    current: ''
  })
  const lastOptions = ref<LibraryScanOptions>({
    includeOldVersions: true,
    checkDependencies: true
  })

  let controller: AbortController | null = null
  let activeRoot = ''
  let activePromise: Promise<LibraryScanResult | null> | null = null

  const stats = computed<LibraryStats>(() =>
    summarizeVarLibrary(result.value?.files ?? [])
  )

  async function scan(
    root: string,
    options: LibraryScanOptions,
    force = false
  ): Promise<LibraryScanResult | null> {
    return scanRoots([root], root, options, force)
  }

  /**
   * 多库根扫描（清理页「扫描范围」可多选）。结果 `root` 取主动库根，
   * 统计页仍按 `result.root === activeGameRoot` 判断自己的结果。
   */
  async function scanRoots(
    roots: readonly string[],
    primaryRoot: string,
    options: LibraryScanOptions,
    force = false
  ): Promise<LibraryScanResult | null> {
    const root = primaryRoot
    const uniqueRoots = [...new Set(roots.filter(Boolean))]
    const scanKey = uniqueRoots.join('|')
    if (scanning.value && activeRoot === scanKey && activePromise) return activePromise
    controller?.abort()
    if (!force && result.value?.root === root) return result.value

    const current = new AbortController()
    controller = current
    activeRoot = scanKey
    lastOptions.value = options
    scanning.value = true
    progress.value = { phase: 'discovering', done: 0, total: null, current: root }

    const pending = scanLibraryRoots(
      uniqueRoots.length > 0 ? uniqueRoots : [root],
      root,
      options,
      {
        readDir: async (dir: string) => (await api.fs.readDir(dir)) as DirDetailEntry[],
        hash: async (path: string) => (await api.fs.fileHash(path, 'sha256')) as string
      },
      current.signal,
      (next) => {
        if (current.signal.aborted) return
        progress.value = next
      }
    )
      .then((next) => {
        if (current.signal.aborted) return null
        result.value = next
        // 趋势快照（B5）：扫描成功就记一条。`recordLibrarySnapshot` 自己会跳过
        // 「与上一条完全相同」的情况，所以重复点扫描不会刷出一串相同的点。
        // 写库失败不能影响扫描结果——趋势是附加信息，不是扫描的一部分。
        const snapshotStats = summarizeVarLibrary(next.files)
        void recordLibrarySnapshot({
          gameRoot: root,
          total: snapshotStats.totalVars,
          bytes: snapshotStats.totalSize,
          duplicateBytes: snapshotStats.duplicateBytes,
          creators: snapshotStats.creatorCount
        }).catch(() => undefined)
        return next
      })
      .catch((error: unknown) => {
        if (current.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
          return null
        }
        throw error
      })
      .finally(() => {
        if (controller === current) {
          scanning.value = false
          controller = null
          activePromise = null
        }
      })

    activePromise = pending
    return pending
  }

  function cancel(): void {
    controller?.abort()
  }

  function setGroups(groups: DuplicateGroup[]): void {
    if (result.value) result.value = { ...result.value, groups }
  }

  function applyDeletion(paths: readonly string[]): void {
    if (!result.value) return
    const removed = new Set(paths)
    const files = result.value.files.filter((file) => !removed.has(file.filePath))
    result.value = {
      ...result.value,
      files,
      groups: buildDuplicateGroups(files, lastOptions.value.includeOldVersions),
      scannedAt: Date.now()
    }
  }

  return {
    result,
    scanning,
    progress,
    stats,
    scan,
    scanRoots,
    cancel,
    setGroups,
    applyDeletion
  }
})
