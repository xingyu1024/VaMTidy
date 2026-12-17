import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 库目录页的数据层（原版 `AddonLibraryService` / `PackagePathService.countByAddonId`）。
 *
 * 两条不变量容易被破坏：
 * - 计数取 `packagePathTable.addonId`（已索引行），而不是磁盘文件数；
 * - 同步一个库根时不能顺手删掉别的库的行——多库根共存时那等于清空索引。
 */

const exists = vi.fn(async (_path: string): Promise<boolean> => true)

vi.mock('../../renderer/src/api', () => ({
  api: { fs: { exists: (path: string) => exists(path) } }
}))

import { PackageDatabase } from '../../renderer/src/db/schema'
import {
  loadAddonLibraries,
  putAddonLibrary,
  removeAddonLibrary,
  syncAddonLibraries
} from '../../renderer/src/db/repositories'

let db: PackageDatabase | null = null

function open(): PackageDatabase {
  db ??= new PackageDatabase()
  return db
}

const LIBRARIES = [
  { root: 'C:\\VaM', addonPath: 'C:\\VaM\\AddonPackages' },
  { root: 'D:\\Extra', addonPath: 'D:\\Extra\\AddonPackages' }
]

async function seedPackage(root: string, filename: string): Promise<string> {
  const filepath = `${root}\\AddonPackages\\Acme\\${filename}.var`
  await open().basePackageTable.put({
    filename,
    author: 'Acme',
    packageName: filename.split('.')[1] ?? 'Pkg',
    version: '1',
    category: 'Scene',
    categoryList: ['Scene'],
    dependenciesCount: 0,
    filesize: 10,
    parsingStatus: 'Normal',
    metaCreateTime: 0,
    thumbnailPath: null,
    filepath,
    gameRoot: root,
    isLatest: true,
    mtime: 0
  })
  await open().packagePathTable.put({ filepath, filename, fileHash: null, addonId: root })
  return filepath
}

beforeEach(async () => {
  exists.mockReset()
  exists.mockResolvedValue(true)
  await open().delete()
  db = null
})

afterEach(async () => {
  if (db) {
    await db.delete()
    db = null
  }
})

describe('syncAddonLibraries', () => {
  it('按库根建行、名称取包目录名，从未索引过的库根进 pending', async () => {
    const first = await syncAddonLibraries(LIBRARIES)
    expect(first.pending).toEqual(['C:\\VaM', 'D:\\Extra'])
    expect(first.views.map((row) => row.id)).toEqual(['C:\\VaM', 'D:\\Extra'])
    expect(first.views.map((row) => row.path)).toEqual([
      'C:\\VaM\\AddonPackages',
      'D:\\Extra\\AddonPackages'
    ])
    expect(first.views.every((row) => row.name === 'AddonPackages' && row.isValid)).toBe(true)
    expect(first.views.every((row) => row.varCount === 0)).toBe(true)
  })

  it('有索引结果的库不再进 pending（空库也只补扫一次）', async () => {
    await seedPackage('C:\\VaM', 'Acme.One.1')
    await syncAddonLibraries(LIBRARIES)
    const second = await syncAddonLibraries(LIBRARIES)
    expect(second.pending).toEqual(['D:\\Extra'])
  })

  it('计数按 addonId 分库统计，且改名在下次对账后保留', async () => {
    await seedPackage('C:\\VaM', 'Acme.One.1')
    await seedPackage('C:\\VaM', 'Acme.Two.1')
    await seedPackage('D:\\Extra', 'Other.Solo.1')

    const { views } = await syncAddonLibraries(LIBRARIES)
    expect(views.map((row) => [row.id, row.varCount])).toEqual([
      ['C:\\VaM', 2],
      ['D:\\Extra', 1]
    ])

    await putAddonLibrary({ ...views[0], name: '主库' })
    const after = await syncAddonLibraries(LIBRARIES)
    expect(after.views.find((row) => row.id === 'C:\\VaM')?.name).toBe('主库')
  })

  it('包目录不存在时重新判定为失效，且删除已移出 gameRoots 的库及其索引', async () => {
    await seedPackage('D:\\Extra', 'Other.Solo.1')
    await syncAddonLibraries(LIBRARIES)

    exists.mockImplementation(async (path: string) => !path.startsWith('D:\\Extra'))
    const kept = await syncAddonLibraries([LIBRARIES[0]])
    expect(kept.views.map((row) => row.id)).toEqual(['C:\\VaM'])
    expect(await open().packagePathTable.count()).toBe(0)
    expect(await open().packagePathTable.where('addonId').equals('D:\\Extra').count()).toBe(0)

    exists.mockResolvedValue(false)
    const invalid = await syncAddonLibraries([LIBRARIES[0]])
    expect(invalid.views[0].isValid).toBe(false)
  })
})

describe('removeAddonLibrary', () => {
  it('只清目标库的包行，保留其他库', async () => {
    await seedPackage('C:\\VaM', 'Acme.One.1')
    await seedPackage('D:\\Extra', 'Other.Solo.1')
    await syncAddonLibraries(LIBRARIES)

    const removed = await removeAddonLibrary('C:\\VaM')
    expect(removed).toBe(1)
    const rows = await loadAddonLibraries()
    expect(rows.map((row) => row.id)).toEqual(['D:\\Extra'])
    expect(rows[0].varCount).toBe(1)
    expect(await open().basePackageTable.count()).toBe(1)
  })
})
