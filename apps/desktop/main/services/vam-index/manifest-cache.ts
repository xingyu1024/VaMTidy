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
    Array.isArray(candidate.dirs) &&
    candidate.entries.every(
      (entry) =>
        typeof entry?.path === 'string' &&
        typeof entry?.size === 'number' &&
        typeof entry?.crc === 'number'
    ) &&
    // 旧版清单没有条目时间（「创建时间」列需要 meta.json 的 zip 时间）：视为过期重建
    candidate.entries.some(
      (entry) => entry.path.toLowerCase().endsWith('meta.json') && typeof entry.time === 'number'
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

  /**
   * 缓存目录的增量账本：`文件名 → {size, mtime}` + 总字节数。
   *
   * 回归（性能计划 P1）：早期 `evictFor()` **每次写盘**都 `readdir` 整个目录并
   * `stat` 每一个文件，于是 N 次写入累计约 N²/2 次 `stat`；实测 4,141 个清单时
   * 单次 58 ms、1,200 次写入累计 72 万次 `stat` / 12.8 s，是首扫 185 s 的主因。
   *
   * 现在：第一次写盘时扫一遍建账，之后写入/淘汰只更新对应条目，**不再扫目录**。
   * 本进程是缓存目录的唯一写者，所以账本不会与磁盘漂移；`dirScanCount` 供测试
   * 断言「写入不再触发目录扫描」。
   */
  private dirIndex: Map<string, { size: number; mtime: number }> | null = null
  private dirTotal = 0
  private dirScanCount = 0

  constructor(private readonly options: ManifestCacheOptions) {
    this.maxFileBytes = options.maxFileBytes ?? 8 * 1024 * 1024
    this.maxTotalBytes = options.maxTotalBytes ?? 256 * 1024 * 1024
    this.maxMemoryEntries = options.maxMemoryEntries ?? 2000
    this.now = options.now ?? Date.now
  }

  /** 诊断用：磁盘缓存目录被完整扫描的次数（正常应恒为 0 或 1）。 */
  get directoryScans(): number {
    return this.dirScanCount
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
    let dirs: string[]
    try {
      const listed = await reader.list()
      entries = listed
        .filter((entry) => !entry.isDir)
        .map((entry) => ({
          path: entry.name,
          size: entry.size,
          crc: entry.crc,
          ...(entry.time === undefined ? {} : { time: entry.time })
        }))
      // 原版类型判定用完整中央目录（含目录条目）：有些包只有空的
      // `Custom/Atom/Person/Morphs/female/` 目录，没有文件，漏了会少 Looks 标签
      dirs = listed.filter((entry) => entry.isDir).map((entry) => entry.name)
    } finally {
      this.options.pool.release(reader)
    }
    const manifest: VarManifest = {
      filePath,
      fileSize,
      fileMtimeMs,
      entries,
      dirs,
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
    const name = `${key}.json`
    const target = join(directory, name)
    await mkdir(directory, { recursive: true })
    await this.ensureDirIndex(directory)

    // 重写同一 key 时，先把它从账本里扣掉，否则 evictFor 会把旧大小重复计入，
    // 导致没超限也误删别人的清单。
    const index = this.dirIndex!
    const previous = index.get(name)
    if (previous) {
      index.delete(name)
      this.dirTotal -= previous.size
    }
    await this.evictFor(name, incomingBytes)

    const temporary = join(directory, `${key}.${process.pid}.${this.now()}.tmp`)
    const writtenAt = this.now()
    try {
      await writeFile(temporary, json, 'utf8')
      await rename(temporary, target)
    } catch (error) {
      await unlink(temporary).catch(() => undefined)
      throw error
    }

    index.set(name, { size: incomingBytes, mtime: writtenAt })
    this.dirTotal += incomingBytes
  }

  /** 首次写盘时扫一遍缓存目录建账；之后复用内存账本。 */
  private async ensureDirIndex(directory: string): Promise<void> {
    if (this.dirIndex) return
    const index = new Map<string, { size: number; mtime: number }>()
    let total = 0
    try {
      for (const name of await readdir(directory)) {
        if (!name.endsWith('.json')) continue
        try {
          const fileStat = await stat(join(directory, name))
          index.set(name, { size: fileStat.size, mtime: fileStat.mtimeMs })
          total += fileStat.size
        } catch {
          // 记录在扫描途中被删：跳过
        }
      }
    } catch {
      // 目录还不存在（mkdir 之后一般不会）
    }
    this.dirScanCount += 1
    this.dirIndex = index
    this.dirTotal = total
  }

  /**
   * 按总容量淘汰最旧的清单 —— **O(k log k)**，k 为缓存文件数，且只跑在
   * 超限时（`dirTotal` 已在账本里维护，正常情况下直接返回）。
   */
  private async evictFor(targetName: string, incomingBytes: number): Promise<void> {
    const index = this.dirIndex!
    const projected = this.dirTotal + incomingBytes
    if (projected <= this.maxTotalBytes) return

    let excess = projected - this.maxTotalBytes
    const candidates = [...index.entries()]
      .filter(([name]) => name !== targetName)
      .sort((a, b) => a[1].mtime - b[1].mtime)
    for (const [name, info] of candidates) {
      if (excess <= 0) break
      const path = join(this.options.cacheDir!, name)
      try {
        await unlink(path)
      } catch {
        // 已被删除或占用：从账本里减掉，避免无限重试
      }
      index.delete(name)
      this.dirTotal -= info.size
      excess -= info.size
    }
  }
}
