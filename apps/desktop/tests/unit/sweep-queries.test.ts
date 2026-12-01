import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it } from 'vitest'
import { PackageDatabase } from '../../renderer/src/db/schema'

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
  if (db) {
    await db.delete()
    db = null
  }
})

async function seedPackages(
  rows: { filename: string; author: string; name: string; version: string; size: number }[]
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
      filepath: `C:\\VaM\\AddonPackages\\${row.author}\\${row.filename}.var`,
      gameRoot: 'C:\\VaM',
      isLatest: index === 0,
      mtime: 0
    }))
  )
  await database.packagePathTable.bulkPut(
    rows.map((row) => ({
      filepath: `C:\\VaM\\AddonPackages\\${row.author}\\${row.filename}.var`,
      filename: row.filename,
      fileHash: null,
      addonId: 'C:\\VaM'
    }))
  )
}

describe('findStaleVersions', () => {
  it('同一包名的多个版本里，除最新外都算旧版', async () => {
    await seedPackages([
      { filename: 'Acme.Hair.3', author: 'Acme', name: 'Hair', version: '3', size: 300 },
      { filename: 'Acme.Hair.2', author: 'Acme', name: 'Hair', version: '2', size: 200 },
      { filename: 'Acme.Hair.1', author: 'Acme', name: 'Hair', version: '1', size: 100 },
      { filename: 'Other.Solo.1', author: 'Other', name: 'Solo', version: '1', size: 50 }
    ])
    const { findStaleVersions } = await import('../../renderer/src/db/repositories')
    const stale = await findStaleVersions('C:/VaM')
    expect(stale).toHaveLength(1)
    expect(stale[0].versions).toEqual(['3', '2', '1'])
    expect(stale[0].stale.map((row) => row.version)).toEqual(['2', '1'])
  })

  it('版本按数值比较，10 比 9 新（不是字典序）', async () => {
    await seedPackages([
      { filename: 'Acme.Pack.9', author: 'Acme', name: 'Pack', version: '9', size: 1 },
      { filename: 'Acme.Pack.10', author: 'Acme', name: 'Pack', version: '10', size: 1 }
    ])
    const { findStaleVersions } = await import('../../renderer/src/db/repositories')
    const stale = await findStaleVersions('C:/VaM')
    expect(stale[0].versions[0]).toBe('10')
    expect(stale[0].stale.map((row) => row.version)).toEqual(['9'])
  })

  it('只有一个版本的包不出现', async () => {
    await seedPackages([
      { filename: 'Acme.Only.1', author: 'Acme', name: 'Only', version: '1', size: 1 }
    ])
    const { findStaleVersions } = await import('../../renderer/src/db/repositories')
    expect(await findStaleVersions('C:/VaM')).toEqual([])
  })
})

describe('findUnusedPackages', () => {
  it('被任何预设引用的包不算未使用；其余按体积降序', async () => {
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
