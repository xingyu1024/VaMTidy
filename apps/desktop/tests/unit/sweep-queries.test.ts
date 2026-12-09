import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it } from 'vitest'
import { getPresetDatabase, PackageDatabase } from '../../renderer/src/db/schema'

/**
 * 清理页「旧版本 / 不被需要」两个标签的查询（alignment-plan A4）。
 *
 * 这两条查询是**纯读**（`basePackageTable` + `packageDependencyTable`），
 * 所以按真实 schema 建库、灌数据、调查询即可测，不需要跑完整同步。
 *
 * 依赖行的方向容易搞反：`filename` 是**引用方**（预设所在包），
 * `dependency` 才是**被引用包**。这条错了会让「不被需要的包」列出全部包。
 */

let db: PackageDatabase | null = null

function open(): PackageDatabase {
  db ??= new PackageDatabase()
  return db
}

afterEach(async () => {
  await getPresetDatabase().basePresetTable.clear()
  if (db) {
    await db.delete()
    db = null
  }
})

async function seedPackages(
  rows: { filename: string; author: string; name: string; version: string; size: number }[],
  root = 'C:\\VaM'
): Promise<void> {
  const database = open()
  await database.basePackageTable.bulkPut(
    rows.map((row, index) => ({
      filename: row.filename,
      author: row.author,
      packageName: row.name,
      version: row.version,
      category: 'Scene',
      categoryList: ['Scene'],
      dependenciesCount: 0,
      filesize: row.size,
      parsingStatus: 'Normal',
      metaCreateTime: 0,
      thumbnailPath: null,
      filepath: `${root}\\AddonPackages\\${row.author}\\${row.filename}.var`,
      gameRoot: root,
      isLatest: index === 0,
      mtime: 0
    }))
  )
  await database.packagePathTable.bulkPut(
    rows.map((row) => ({
      filepath: `${root}\\AddonPackages\\${row.author}\\${row.filename}.var`,
      filename: row.filename,
      fileHash: null,
      addonId: root
    }))
  )
}

describe('findOldVersionGroups', () => {
  it('同一包名的全部版本都列出（含最新版），组内按 filename 排序', async () => {
    await seedPackages([
      { filename: 'Acme.Hair.3', author: 'Acme', name: 'Hair', version: '3', size: 300 },
      { filename: 'Acme.Hair.2', author: 'Acme', name: 'Hair', version: '2', size: 200 },
      { filename: 'Acme.Hair.1', author: 'Acme', name: 'Hair', version: '1', size: 100 },
      { filename: 'Other.Solo.1', author: 'Other', name: 'Solo', version: '1', size: 50 }
    ])
    const { findOldVersionGroups } = await import('../../renderer/src/db/repositories')
    const groups = await findOldVersionGroups('C:/VaM')
    expect(groups).toHaveLength(1)
    expect(groups[0].key).toBe('Acme.Hair')
    expect(groups[0].versions.map((row) => row.version)).toEqual(['1', '2', '3'])
  })

  it('版本号 10 与 9 都列出，组内按 filename 字典序', async () => {
    await seedPackages([
      { filename: 'Acme.Pack.9', author: 'Acme', name: 'Pack', version: '9', size: 1 },
      { filename: 'Acme.Pack.10', author: 'Acme', name: 'Pack', version: '10', size: 1 }
    ])
    const { findOldVersionGroups } = await import('../../renderer/src/db/repositories')
    const groups = await findOldVersionGroups('C:/VaM')
    expect(groups[0].versions.map((row) => row.version)).toEqual(['10', '9'])
  })

  it('只有一个版本的包不出现', async () => {
    await seedPackages([
      { filename: 'Acme.Only.1', author: 'Acme', name: 'Only', version: '1', size: 1 }
    ])
    const { findOldVersionGroups } = await import('../../renderer/src/db/repositories')
    expect(await findOldVersionGroups('C:/VaM')).toEqual([])
  })

  it('被需要数量：精确依赖按版本算，最新版合并同包全部依赖', async () => {
    await seedPackages([
      { filename: 'Acme.Hair.1', author: 'Acme', name: 'Hair', version: '1', size: 1 },
      { filename: 'Acme.Hair.2', author: 'Acme', name: 'Hair', version: '2', size: 1 },
      { filename: 'Acme.Hair.3', author: 'Acme', name: 'Hair', version: '3', size: 1 },
      { filename: 'Preset.One.1', author: 'Preset', name: 'One', version: '1', size: 1 },
      { filename: 'Preset.Two.1', author: 'Preset', name: 'Two', version: '1', size: 1 }
    ])
    const database = open()
    await database.packageDependencyTable.bulkPut([
      { id: 'Preset.One.1::Acme.Hair.1', filename: 'Preset.One.1', dependency: 'Acme.Hair.1' },
      {
        id: 'Preset.Two.1::Acme.Hair.latest',
        filename: 'Preset.Two.1',
        dependency: 'Acme.Hair.latest'
      }
    ])
    const { findOldVersionGroups } = await import('../../renderer/src/db/repositories')
    const groups = await findOldVersionGroups('C:/VaM')
    const counts = Object.fromEntries(
      groups[0].versions.map((row) => [row.version, row.dependentCount])
    )
    expect(counts).toEqual({ '1': 1, '2': 0, '3': 2 })
  })

  it('被需要来源限定库根后，其他库根的引用不算数', async () => {
    await seedPackages(
      [
        { filename: 'Acme.Hair.1', author: 'Acme', name: 'Hair', version: '1', size: 1 },
        { filename: 'Acme.Hair.2', author: 'Acme', name: 'Hair', version: '2', size: 1 }
      ],
      'C:\\VaM'
    )
    await seedPackages(
      [{ filename: 'Preset.Far.1', author: 'Preset', name: 'Far', version: '1', size: 1 }],
      'D:\\VaM'
    )
    const database = open()
    await database.packageDependencyTable.bulkPut([
      { id: 'Preset.Far.1::Acme.Hair.1', filename: 'Preset.Far.1', dependency: 'Acme.Hair.1' }
    ])
    const { findOldVersionGroups } = await import('../../renderer/src/db/repositories')
    const local = await findOldVersionGroups(['C:/VaM', 'D:/VaM'], 'C:/VaM')
    expect(local[0].versions.map((row) => row.dependentCount)).toEqual([0, 0])
    const far = await findOldVersionGroups(['C:/VaM', 'D:/VaM'], 'D:/VaM')
    expect(far[0].versions.map((row) => row.dependentCount)).toEqual([1, 1])
  })
})

describe('多库根扫描范围', () => {
  it('旧版本按多个库根合并比较，而不是各根各算', async () => {
    await seedPackages(
      [{ filename: 'Acme.Hair.1', author: 'Acme', name: 'Hair', version: '1', size: 1 }],
      'C:\\VaM'
    )
    await seedPackages(
      [{ filename: 'Acme.Hair.2', author: 'Acme', name: 'Hair', version: '2', size: 1 }],
      'D:\\VaM'
    )
    const { findOldVersionGroups } = await import('../../renderer/src/db/repositories')
    expect(await findOldVersionGroups('C:/VaM')).toEqual([])
    const both = await findOldVersionGroups(['C:/VaM', 'D:/VaM'])
    expect(both).toHaveLength(1)
    expect(both[0].versions.map((row) => row.version)).toEqual(['1', '2'])
  })
})

describe('forgetPackagesByPath', () => {
  it('同名包在另一个库根还有副本时，不删共享依赖行', async () => {
    await seedPackages(
      [{ filename: 'Acme.Shared.1', author: 'Acme', name: 'Shared', version: '1', size: 1 }],
      'C:\\VaM'
    )
    await seedPackages(
      [{ filename: 'Acme.Shared.1', author: 'Acme', name: 'Shared', version: '1', size: 1 }],
      'D:\\VaM'
    )
    const database = open()
    await database.packageDependencyTable.bulkPut([
      { id: 'Preset.X.1::Acme.Shared.1', filename: 'Preset.X.1', dependency: 'Acme.Shared.1' }
    ])
    const { forgetPackagesByPath } = await import('../../renderer/src/db/repositories')
    await forgetPackagesByPath(['C:\\VaM\\AddonPackages\\Acme\\Acme.Shared.1.var'])
    expect(await database.basePackageTable.count()).toBe(1)
    expect(await database.packageDependencyTable.count()).toBe(1)
    await forgetPackagesByPath(['D:\\VaM\\AddonPackages\\Acme\\Acme.Shared.1.var'])
    expect(await database.basePackageTable.count()).toBe(0)
    expect(await database.packageDependencyTable.count()).toBe(0)
  })
})

describe('findUnusedPackages', () => {
  it('被任何包引用的包不算未使用；其余按体积降序', async () => {
    await seedPackages([
      { filename: 'Acme.Used.1', author: 'Acme', name: 'Used', version: '1', size: 10 },
      { filename: 'Acme.Big.1', author: 'Acme', name: 'Big', version: '1', size: 900 },
      { filename: 'Acme.Small.1', author: 'Acme', name: 'Small', version: '1', size: 5 }
    ])
    const database = open()
    await database.packageDependencyTable.bulkPut([
      // 预设所在包 Preset.Thing 引用了 Acme.Used
      { id: 'Preset.Thing::Acme.Used.1', filename: 'Preset.Thing.1', dependency: 'Acme.Used.1' }
    ])
    const { findUnusedPackages } = await import('../../renderer/src/db/repositories')
    const unused = await findUnusedPackages('C:/VaM')
    expect(unused.map((row) => row.fileName)).toEqual(['Acme.Big.1.var', 'Acme.Small.1.var'])
    expect(unused[0].size).toBe(900)
  })

  it('「被需要来源」限定库根后，其他库根的引用不算数', async () => {
    await seedPackages([
      { filename: 'Acme.Used.1', author: 'Acme', name: 'Used', version: '1', size: 10 },
      { filename: 'Preset.Thing.1', author: 'Preset', name: 'Thing', version: '1', size: 1 }
    ])
    const database = open()
    await database.packageDependencyTable.bulkPut([
      { id: 'Preset.Thing.1::Acme.Used.1', filename: 'Preset.Thing.1', dependency: 'Acme.Used.1' }
    ])
    const { findUnusedPackages } = await import('../../renderer/src/db/repositories')
    // Preset.Thing 自己没被引用，仍会出现在结果里；Acme.Used 被它引用
    expect((await findUnusedPackages('C:/VaM')).map((row) => row.fileName)).toEqual([
      'Preset.Thing.1.var'
    ])
    expect((await findUnusedPackages('C:/VaM', 'D:/Other')).map((row) => row.fileName)).toEqual([
      'Acme.Used.1.var',
      'Preset.Thing.1.var'
    ])
  })

  it('开启「考虑预设依赖关系」后，预设引用的包不算未使用', async () => {
    await seedPackages([
      { filename: 'Acme.Used.1', author: 'Acme', name: 'Used', version: '1', size: 10 },
      { filename: 'Acme.Free.1', author: 'Acme', name: 'Free', version: '1', size: 20 }
    ])
    await getPresetDatabase().basePresetTable.put({
      filepath: 'C:\\VaM\\Saves\\Scene\\Preset.json',
      filename: 'Preset.json',
      gameId: 'C:/VaM',
      type: 'scene',
      ext: 'json',
      packages_count: 1,
      created_at: 0,
      modified_at: 0,
      dependencies_loaded: true,
      dependencies: ['Acme.Used.1']
    })
    const { findUnusedPackages } = await import('../../renderer/src/db/repositories')
    expect((await findUnusedPackages('C:/VaM')).map((row) => row.fileName)).toContain(
      'Acme.Used.1.var'
    )
    expect(
      (await findUnusedPackages('C:/VaM', undefined, true)).map((row) => row.fileName)
    ).toEqual(['Acme.Free.1.var'])
  })

  it('依赖方向反了会列出全部包（回归守卫）', async () => {
    await seedPackages([
      { filename: 'Acme.A.1', author: 'Acme', name: 'A', version: '1', size: 1 },
      { filename: 'Acme.B.1', author: 'Acme', name: 'B', version: '1', size: 1 }
    ])
    const database = open()
    // 只有 A 被引用（作为 dependency），B 没被引用
    await database.packageDependencyTable.bulkPut([
      { id: 'x::Acme.A.1', filename: 'Some.Preset.1', dependency: 'Acme.A.1' }
    ])
    const { findUnusedPackages } = await import('../../renderer/src/db/repositories')
    const unused = await findUnusedPackages('C:/VaM')
    expect(unused.map((row) => row.fileName)).toEqual(['Acme.B.1.var'])
  })
})
