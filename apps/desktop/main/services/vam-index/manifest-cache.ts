import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { EntryReader, VarManifest } from '@vamtidy/vam-formats'

export interface ManifestReaderPool {
  acquire(filePath: string): Promise<EntryReader>
  release(reader: EntryReader): void
}

interface ManifestCacheOptions {
  cacheDir: string | null
  pool: ManifestReaderPool
  maxFileBytes?: number
  maxTotalBytes?: number
  maxMemoryEntries?: number
  now?: () => number
}

function isManifest(value: unknown): value is VarManifest {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<VarManifest>
  return (
    typeof candidate.filePath === 'string' &&
    typeof candidate.fileSize === 'number' &&
    typeof candidate.fileMtimeMs === 'number' &&
    typeof candidate.builtAt === 'number' &&
    Array.isArray(candidate.entries) &&
    candidate.entries.every(
      (entry) =>
        typeof entry?.path === 'string' &&
        typeof entry?.size === 'number' &&
        typeof entry?.crc === 'number'
    )
  )
}

export class VarManifestCache {
  private readonly memory = new Map<string, VarManifest>()
  private readonly inFlight = new Map<string, Promise<VarManifest>>()
  private readonly maxFileBytes: number
  private readonly maxTotalBytes: number
  private readonly maxMemoryEntries: number
  private readonly now: () => number

  constructor(private readonly options: ManifestCacheOptions) {
    this.maxFileBytes = options.maxFileBytes ?? 8 * 1024 * 1024
    this.maxTotalBytes = options.maxTotalBytes ?? 256 * 1024 * 1024
    this.maxMemoryEntries = options.maxMemoryEntries ?? 2000
    this.now = options.now ?? Date.now
  }

  async get(filePath: string): Promise<VarManifest> {
    const path = resolve(filePath)
    const fileStat = await stat(path)
    const key = createHash('sha256').update(path).digest('hex')
    const cached = this.memory.get(key)
    if (cached && this.matches(cached, fileStat)) {
      this.touch(key, cached)
      return cached
    }
    if (cached) this.memory.delete(key)

    const disk = await this.readDisk(key)
    if (disk && this.matches(disk, fileStat)) {
      this.touch(key, disk)
      return disk
    }

    const pending = this.inFlight.get(key)
    if (pending) return pending
    const building = this.build(path, key, fileStat.size, fileStat.mtimeMs)
    this.inFlight.set(key, building)
    try {
      return await building
    } finally {
      this.inFlight.delete(key)
    }
  }

  private matches(manifest: VarManifest, fileStat: Awaited<ReturnType<typeof stat>>): boolean {
    return manifest.fileSize === fileStat.size && manifest.fileMtimeMs === fileStat.mtimeMs
  }

  private async build(
    filePath: string,
    key: string,
    fileSize: number,
    fileMtimeMs: number
  ): Promise<VarManifest> {
    const reader = await this.options.pool.acquire(filePath)
    let entries: VarManifest['entries']
    try {
      const listed = await reader.list()
      entries = listed
        .filter((entry) => !entry.isDir)
        .map((entry) => ({ path: entry.name, size: entry.size, crc: entry.crc }))
    } finally {
      this.options.pool.release(reader)
    }
    const manifest: VarManifest = {
      filePath,
      fileSize,
      fileMtimeMs,
      entries,
      builtAt: this.now()
    }
    this.touch(key, manifest)
    await this.writeDisk(key, manifest).catch(() => undefined)
    return manifest
  }

  private touch(key: string, manifest: VarManifest): void {
    this.memory.delete(key)
    this.memory.set(key, manifest)
    while (this.memory.size > this.maxMemoryEntries) {
      const oldest = this.memory.keys().next().value
      if (oldest === undefined) break
      this.memory.delete(oldest)
    }
  }

  private async readDisk(key: string): Promise<VarManifest | null> {
    if (!this.options.cacheDir) return null
    try {
      const file = join(this.options.cacheDir, `${key}.json`)
      const fileStat = await stat(file)
      if (fileStat.size > this.maxFileBytes) return null
      const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
      return isManifest(parsed) ? parsed : null
    } catch {
      return null
    }
  }

  private async writeDisk(key: string, manifest: VarManifest): Promise<void> {
    if (!this.options.cacheDir) return
    const json = JSON.stringify(manifest)
    const incomingBytes = Buffer.byteLength(json)
    if (incomingBytes > this.maxFileBytes) return

    const directory = this.options.cacheDir
    const target = join(directory, `${key}.json`)
    await mkdir(directory, { recursive: true })
    await this.evictFor(directory, target, incomingBytes)
    const temporary = join(directory, `${key}.${process.pid}.${this.now()}.tmp`)
    try {
      await writeFile(temporary, json, 'utf8')
      await rename(temporary, target)
    } catch (error) {
      await unlink(temporary).catch(() => undefined)
      throw error
    }
  }

  private async evictFor(directory: string, target: string, incomingBytes: number): Promise<void> {
    const files = (await readdir(directory)).filter((name) => name.endsWith('.json'))
    const entries = await Promise.all(
      files.map(async (name) => {
        const path = join(directory, name)
        const fileStat = await stat(path)
        return { path, size: fileStat.size, mtime: fileStat.mtimeMs }
      })
    )
    const others = entries.filter((entry) => entry.path !== target).sort((a, b) => a.mtime - b.mtime)
    const targetSize = entries.find((entry) => entry.path === target)?.size ?? 0
    let total = targetSize + others.reduce((sum, entry) => sum + entry.size, 0)
    for (const entry of others) {
      if (total + incomingBytes <= this.maxTotalBytes) break
      await unlink(entry.path)
      total -= entry.size
    }
  }
}
