import type {
  DirDetailEntry,
  LibraryScanIssue,
  LibraryScanOptions,
  LibraryScanResult,
  LibraryVarFile
} from '@vamtidy/contracts'
import { buildDuplicateGroups, parseVarFileName } from '@vamtidy/vam-formats'
import { mapConcurrent } from './concurrency'

/** 哈希并发数：原先是内联写死的 3，抽成常量以便与其它限并发点对齐。 */
const HASH_CONCURRENCY = 3

export interface LibraryScanDeps {
  readDir: (dir: string) => Promise<DirDetailEntry[]>
  hash: (path: string) => Promise<string>
}

export interface LibraryScanProgress {
  phase: 'discovering' | 'hashing'
  done: number
  total: number | null
  current: string
}

function abortError(): Error {
  const error = new Error('扫描已取消')
  error.name = 'AbortError'
  return error
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError()
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function scanLibrary(
  root: string,
  options: LibraryScanOptions,
  deps: LibraryScanDeps,
  signal?: AbortSignal,
  onProgress?: (progress: LibraryScanProgress) => void
): Promise<LibraryScanResult> {
  return scanLibraryRoots([root], root, options, deps, signal, onProgress)
}

/**
 * 多库根扫描：目录遍历与重复分组都在同一批文件上完成，跨库根的重复包
 * 才会被归到同一组（原版「扫描范围」可多选库目录）。
 */
export async function scanLibraryRoots(
  roots: readonly string[],
  primaryRoot: string,
  options: LibraryScanOptions,
  deps: LibraryScanDeps,
  signal?: AbortSignal,
  onProgress?: (progress: LibraryScanProgress) => void
): Promise<LibraryScanResult> {
  const files: LibraryVarFile[] = []
  const issues: LibraryScanIssue[] = []
  const queue = [...new Set(roots)]
  let scannedDirs = 0
  let skippedSymlinks = 0

  while (queue.length > 0) {
    throwIfAborted(signal)
    const current = queue.shift()!
    let entries: DirDetailEntry[]
    try {
      entries = await deps.readDir(current)
    } catch (error) {
      issues.push({ path: current, message: errorMessage(error) })
      scannedDirs += 1
      onProgress?.({
        phase: 'discovering',
        done: scannedDirs,
        total: null,
        current
      })
      continue
    }

    throwIfAborted(signal)
    for (const entry of entries) {
      if (entry.isDirectory) {
        if (!entry.isSymlink) queue.push(entry.path)
        continue
      }
      if (!/\.var$/i.test(entry.name)) continue
      if (entry.isSymlink) skippedSymlinks += 1
      const normalized = entry.path.replace(/\\/g, '/')
      const fileName = normalized.split('/').pop() ?? entry.name
      files.push({
        filePath: entry.path,
        fileName,
        dir: normalized.slice(0, -(fileName.length + 1)),
        size: entry.size,
        mtime: entry.mtime,
        isSymlink: entry.isSymlink,
        packageId: parseVarFileName(entry.path)
      })
    }

    scannedDirs += 1
    onProgress?.({
      phase: 'discovering',
      done: scannedDirs,
      total: null,
      current
    })
  }

  files.sort((a, b) => a.filePath.localeCompare(b.filePath))
  const candidates = buildDuplicateGroups(files, options.includeOldVersions)
  const hashTargets = new Map<string, LibraryVarFile>()
  for (const group of candidates) {
    const firstSize = group.files[0]?.size
    if (!group.files.every((file) => file.size === firstSize)) continue
    for (const file of group.files) hashTargets.set(file.filePath, file)
  }

  const targets = [...hashTargets.values()]
  const hashes = new Map<string, string>()
  let completed = 0
  await mapConcurrent(targets, HASH_CONCURRENCY, async (file) => {
    throwIfAborted(signal)
    try {
      hashes.set(file.filePath, await deps.hash(file.filePath))
    } catch (error) {
      issues.push({ path: file.filePath, message: errorMessage(error) })
    }
    completed += 1
    onProgress?.({
      phase: 'hashing',
      done: completed,
      total: targets.length,
      current: file.filePath
    })
  })
  throwIfAborted(signal)

  const hashedFiles = files.map((file) =>
    hashes.has(file.filePath) ? { ...file, hash: hashes.get(file.filePath) } : file
  )
  return {
    root: primaryRoot,
    scannedAt: Date.now(),
    files: hashedFiles,
    groups: buildDuplicateGroups(hashedFiles, options.includeOldVersions),
    skippedSymlinks,
    issues
  }
}
