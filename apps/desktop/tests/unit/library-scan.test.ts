import { describe, expect, it, vi } from 'vitest'
import type { DirDetailEntry } from '@vamtidy/contracts'
import { scanLibrary, type LibraryScanDeps } from '../../renderer/src/utils/library-scan'

function entry(
  path: string,
  isDirectory = false,
  size = 0,
  isSymlink = false
): DirDetailEntry {
  const name = path.replace(/\\/g, '/').split('/').pop() ?? path
  return {
    name,
    path,
    isDirectory,
    size,
    mtime: 0,
    isSymlink,
    isHidden: false,
    isFavorite: false
  }
}

function deps(entries: Record<string, DirDetailEntry[]>): LibraryScanDeps {
  return {
    readDir: vi.fn(async (dir: string) => entries[dir] ?? []),
    hash: vi.fn(async (path: string) => (path.includes('.2.var') ? 'same' : 'same'))
  }
}

describe('库扫描编排', () => {
  it('递归扫描 VAR、跳过软链接目录并只哈希同尺寸候选', async () => {
    const root = 'C:/Library'
    const scanDeps = deps({
      [root]: [entry(`${root}/AddonPackages`, true), entry(`${root}/Loop`, true, 0, true)],
      [`${root}/AddonPackages`]: [
        entry(`${root}/AddonPackages/Acme.Package.1.var`, false, 10),
        entry(`${root}/AddonPackages/Acme.Package.2.var`, false, 10),
        entry(`${root}/AddonPackages/Other.Single.1.var`, false, 5),
        entry(`${root}/AddonPackages/Acme.Link.1.var`, false, 10, true)
      ]
    })

    const result = await scanLibrary(
      root,
      { includeOldVersions: true, checkDependencies: true },
      scanDeps
    )

    expect(result.files).toHaveLength(4)
    expect(result.skippedSymlinks).toBe(1)
    expect(result.groups).toHaveLength(1)
    expect(result.groups[0].type).toBe('identical')
    expect(result.groups[0].keeperPath).toBe(`${root}/AddonPackages/Acme.Package.2.var`)
    expect(scanDeps.readDir).toHaveBeenCalledTimes(2)
    expect(scanDeps.hash).toHaveBeenCalledTimes(2)
  })

  it('尺寸不同的重复组直接判为 conflict，不读取整包哈希', async () => {
    const root = 'C:/Library'
    const scanDeps = deps({
      [root]: [
        entry(`${root}/Acme.Package.1.var`, false, 10),
        entry(`${root}/Acme.Package.2.var`, false, 20)
      ]
    })

    const result = await scanLibrary(
      root,
      { includeOldVersions: true, checkDependencies: true },
      scanDeps
    )

    expect(result.groups[0].type).toBe('conflict')
    expect(scanDeps.hash).not.toHaveBeenCalled()
  })

  it('单个哈希失败记录问题并保守判为 conflict', async () => {
    const root = 'C:/Library'
    const scanDeps = deps({
      [root]: [
        entry(`${root}/Acme.Package.1.var`, false, 10),
        entry(`${root}/Acme.Package.2.var`, false, 10)
      ]
    })
    scanDeps.hash = vi.fn(async (path: string) => {
      if (path.includes('.1.var')) throw new Error('locked')
      return 'same'
    })

    const result = await scanLibrary(
      root,
      { includeOldVersions: true, checkDependencies: true },
      scanDeps
    )

    expect(result.groups[0].type).toBe('conflict')
    expect(result.issues).toEqual([{ path: `${root}/Acme.Package.1.var`, message: 'locked' }])
  })

  it('取消信号阻止继续读取后续目录', async () => {
    const root = 'C:/Library'
    const controller = new AbortController()
    const scanDeps = deps({
      [root]: [entry(`${root}/A`, true), entry(`${root}/B`, true)]
    })

    await expect(
      scanLibrary(
        root,
        { includeOldVersions: true, checkDependencies: true },
        scanDeps,
        controller.signal,
        (progress) => {
          if (progress.phase === 'discovering' && progress.done === 1) controller.abort()
        }
      )
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(scanDeps.readDir).toHaveBeenCalledTimes(1)
  })
})
