import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm, stat as fsStat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { EntryReader } from '@vamtidy/vam-formats'
import { MemoryEntryReader } from '../../../../packages/vam-formats/tests/helpers/memory-entry-reader'
import { VarManifestCache } from '../../main/services/vam-index/manifest-cache'

class FakePool {
  listCalls = 0

  constructor(private readonly reader: MemoryEntryReader) {}

  async acquire(): Promise<EntryReader> {
    this.listCalls += 1
    return this.reader
  }

  release(): void {}
}

const tempDirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'vamtidy-manifest-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('VAR 清单缓存', () => {
  it('内存命中不重复列目录，mtime 变化后失效', async () => {
    const dir = await tempDir()
    const file = join(dir, 'Creator.Pkg.1.var')
    await writeFile(file, 'zip')
    const reader = new MemoryEntryReader({ 'meta.json': '{}' }, ['Custom/'])
    const pool = new FakePool(reader)
    const cache = new VarManifestCache({ cacheDir: null, pool })

    const first = await cache.get(file)
    const second = await cache.get(file)
    expect(second).toEqual(first)
    expect(pool.listCalls).toBe(1)
    expect(first.entries).toEqual([
      { path: 'meta.json', size: 2, crc: 0, time: Date.UTC(2026, 10, 22, 11, 20, 40) }
    ])

    const next = new Date(Date.now() + 2000)
    await utimes(file, next, next)
    await cache.get(file)
    expect(pool.listCalls).toBe(2)
  })

  it('磁盘缓存可被新实例读取', async () => {
    const dir = await tempDir()
    const file = join(dir, 'Creator.Pkg.1.var')
    await writeFile(file, 'zip')
    const reader = new MemoryEntryReader({ 'meta.json': '{}' })
    const pool = new FakePool(reader)
    const cacheDir = join(dir, 'cache')

    await new VarManifestCache({ cacheDir, pool }).get(file)
    const cached = await new VarManifestCache({ cacheDir, pool }).get(file)

    expect(cached.entries).toEqual([
      { path: 'meta.json', size: 2, crc: 0, time: Date.UTC(2026, 10, 22, 11, 20, 40) }
    ])
    expect(pool.listCalls).toBe(1)
  })

  it('旧版清单（条目无时间）视为过期并重建，让「创建时间」拿到 meta.json 的 zip 时间', async () => {
    const dir = await tempDir()
    const file = join(dir, 'Creator.Pkg.1.var')
    await writeFile(file, 'zip')
    const cacheDir = join(dir, 'cache')
    const stat = await fsStat(file)

    // 伪造一份旧格式磁盘清单：同 size/mtime，但条目没有 time
    await mkdir(cacheDir, { recursive: true })
    const key = createHash('sha256').update(file).digest('hex')
    await writeFile(
      join(cacheDir, `${key}.json`),
      JSON.stringify({
        filePath: file,
        fileSize: stat.size,
        fileMtimeMs: stat.mtimeMs,
        builtAt: Date.now(),
        entries: [{ path: 'meta.json', size: 2, crc: 0 }]
      })
    )

    const reader = new MemoryEntryReader({ 'meta.json': '{}' })
    const pool = new FakePool(reader)
    const manifest = await new VarManifestCache({ cacheDir, pool }).get(file)
    expect(pool.listCalls).toBe(1)
    expect(manifest.entries[0]?.time).toBe(Date.UTC(2026, 10, 22, 11, 20, 40))
  })

  it('超过单文件上限时不写盘', async () => {
    const dir = await tempDir()
    const file = join(dir, 'Creator.Pkg.1.var')
    await writeFile(file, 'zip')
    const reader = new MemoryEntryReader({ 'meta.json': '{}' })
    const pool = new FakePool(reader)
    const cacheDir = join(dir, 'cache')
    const cache = new VarManifestCache({ cacheDir, pool, maxFileBytes: 16 })

    await cache.get(file)
    expect(await readdir(cacheDir).catch(() => [])).toEqual([])
  })

  it('磁盘缓存写入失败时仍返回清单', async () => {
    const dir = await tempDir()
    const file = join(dir, 'Creator.Pkg.1.var')
    const blockedCacheDir = join(dir, 'cache-file')
    await writeFile(file, 'zip')
    await writeFile(blockedCacheDir, 'not a directory')
    const reader = new MemoryEntryReader({ 'meta.json': '{}' })
    const pool = new FakePool(reader)
    const cache = new VarManifestCache({ cacheDir: blockedCacheDir, pool })

    await expect(cache.get(file)).resolves.toMatchObject({
      entries: [{ path: 'meta.json', size: 2, crc: 0 }]
    })
  })

  it('总容量超限时淘汰最旧磁盘清单', async () => {
    const dir = await tempDir()
    const first = join(dir, 'Creator.First.1.var')
    const second = join(dir, 'Creator.Second.1.var')
    await writeFile(first, 'zip')
    await writeFile(second, 'zip')
    const reader = new MemoryEntryReader({ 'meta.json': '{}' })
    const pool = new FakePool(reader)
    const cacheDir = join(dir, 'cache')
    const cache = new VarManifestCache({ cacheDir, pool, maxTotalBytes: 1 })

    await cache.get(first)
    await cache.get(second)
    expect(await readdir(cacheDir)).toHaveLength(1)
  })

  it('内存 LRU 淘汰后重新读取', async () => {
    const dir = await tempDir()
    const first = join(dir, 'Creator.First.1.var')
    const second = join(dir, 'Creator.Second.1.var')
    await writeFile(first, 'zip')
    await writeFile(second, 'zip')
    const reader = new MemoryEntryReader({ 'meta.json': '{}' })
    const pool = new FakePool(reader)
    const cache = new VarManifestCache({ cacheDir: null, pool, maxMemoryEntries: 1 })

    await cache.get(first)
    await cache.get(second)
    await cache.get(first)
    expect(pool.listCalls).toBe(3)
  })

  /**
   * 回归（性能计划 P1）：早期 `evictFor()` 每次写盘都 `readdir` + 逐文件 `stat`，
   * N 次写入累计约 N²/2 次目录读取。改成增量账本后，目录**最多只扫一次**。
   */
  it('多次写盘不再重复扫描缓存目录', async () => {
    const dir = await tempDir()
    const cacheDir = join(dir, 'cache')
    const reader = new MemoryEntryReader({ 'meta.json': '{}' })
    const pool = new FakePool(reader)
    const cache = new VarManifestCache({ cacheDir, pool })

    for (let index = 0; index < 25; index += 1) {
      const file = join(dir, `Creator.Pkg${index}.1.var`)
      await writeFile(file, 'zip')
      await cache.get(file)
    }

    expect(await readdir(cacheDir)).toHaveLength(25)
    expect(cache.directoryScans).toBe(1)
  })

  /**
   * 增量账本必须与磁盘一致：同一个 key 重写（包被更新）后总容量不能重复计入，
   * 否则会在没超限时误删别人的清单。
   */
  it('同一清单重写后仍能按总容量正确淘汰', async () => {
    const dir = await tempDir()
    const cacheDir = join(dir, 'cache')
    const first = join(dir, 'Creator.First.1.var')
    const second = join(dir, 'Creator.Second.1.var')
    await writeFile(first, 'zip')
    await writeFile(second, 'zip')
    const reader = new MemoryEntryReader({ 'meta.json': '{}' })
    const pool = new FakePool(reader)
    const cache = new VarManifestCache({ cacheDir, pool, maxTotalBytes: 600 })

    await cache.get(first)
    // 改 mtime 触发重新解析与重写（同一 key 覆盖）
    const next = new Date(Date.now() + 5000)
    await utimes(first, next, next)
    await cache.get(first)
    await cache.get(second)

    // 两条清单各约 150 B，600 B 上限下不该被淘汰
    expect(await readdir(cacheDir)).toHaveLength(2)
  })
})
