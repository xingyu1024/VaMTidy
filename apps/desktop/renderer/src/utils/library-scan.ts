import type {
  DirDetailEntry,
  LibraryScanIssue,
  LibraryScanOptions,
  LibraryScanResult,
  LibraryVarFile
} from '@vamtidy/contracts'
import { buildDuplicateGroups, parseVarFileName } from '@vamtidy/vam-formats'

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
  const files: LibraryVarFile[] = []
  const issues: LibraryScanIssue[] = []
  const queue = [root]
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
  let cursor = 0
  let completed = 0
  async function hashWorker(): Promise<void> {
    while (cursor < targets.length) {
      throwIfAborted(signal)
      const file = targets[cursor++]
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
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(3, targets.length) }, () => hashWorker())
  )
  throwIfAborted(signal)

  const hashedFiles = files.map((file) =>
    hashes.has(file.filePath) ? { ...file, hash: hashes.get(file.filePath) } : file
  )
  return {
    root,
    scannedAt: Date.now(),
    files: hashedFiles,
    groups: buildDuplicateGroups(hashedFiles, options.includeOldVersions),
    skippedSymlinks,
    issues
  }
}
