import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises'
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
    expect(first.entries).toEqual([{ path: 'meta.json', size: 2, crc: 0 }])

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

    expect(cached.entries).toEqual([{ path: 'meta.json', size: 2, crc: 0 }])
    expect(pool.listCalls).toBe(1)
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
})
