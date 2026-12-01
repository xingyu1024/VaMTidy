import 'fake-indexeddb/auto'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import {
  CollectionDatabase,
  getStatisticsDatabase,
  type StatisticsDatabase
} from '../../renderer/src/db/schema'

/**
 * 评分标注与趋势快照（alignment-plan B5）。
 *
 * 两条不可退让的语义：
 * 1. 评分 <= 0 是**删除记录**，不是存 0 —— 存 0 会让「已评分数」把它算进去。
 * 2. 与上一条快照完全相同的扫描**不写新行** —— 否则用户连点扫描会刷出一串相同的点。
 */

let db: CollectionDatabase | null = null
let stats: StatisticsDatabase | null = null

function open(): CollectionDatabase {
  db ??= new CollectionDatabase()
  return db
}

function openStats(): StatisticsDatabase {
  stats ??= getStatisticsDatabase()
  return stats
}

beforeEach(async () => {
  // fake-indexeddb 的数据库在测试文件内共享，用例之间必须清表，
  // 否则后一个用例会读到前一个写进去的行。
  await open().varAnnotationTable.clear()
  await openStats().librarySnapshotTable.clear()
})

afterAll(async () => {
  if (db) {
    await db.delete()
    db = null
  }
  if (stats) {
    await stats.delete()
    stats = null
  }
})

describe('评分标注', () => {
  it('写入后可按最近更新读出；<=0 删除', async () => {
    const { loadVarRatings, saveVarRating } = await import('../../renderer/src/db/repositories')
    await saveVarRating('Acme.Dress.1.var', 4)
    await saveVarRating('Acme.Hat.2.var', 5)
    const ratings = await loadVarRatings()
    expect(ratings).toHaveLength(2)
    expect(ratings.find((row) => row.filename === 'Acme.Dress.1.var')?.rating).toBe(4)

    await saveVarRating('Acme.Dress.1.var', 0)
    expect(await loadVarRatings()).toHaveLength(1)
  })

  it('评分钳到 1–5 的整数；小数四舍五入', async () => {
    const { loadVarRatings, saveVarRating } = await import('../../renderer/src/db/repositories')
    await saveVarRating('A.B.1.var', 4.6)
    await saveVarRating('A.C.1.var', 99)
    const ratings = await loadVarRatings()
    expect(ratings.find((row) => row.filename === 'A.B.1.var')?.rating).toBe(5)
    expect(ratings.find((row) => row.filename === 'A.C.1.var')?.rating).toBe(5)
  })

  it('库里历史脏值（0 或越界）不被当成有效评分', async () => {
    const { loadVarRatings } = await import('../../renderer/src/db/repositories')
    const database = open()
    await database.varAnnotationTable.bulkPut([
      { filename: 'ok.var', rating: 3, updatedAt: 1 },
      { filename: 'zero.var', rating: 0, updatedAt: 2 },
      { filename: 'huge.var', rating: 99, updatedAt: 3 },
      { filename: 'nan.var', rating: Number.NaN, updatedAt: 4 }
    ])
    const ratings = await loadVarRatings()
    expect(ratings.map((row) => row.filename)).toEqual(['ok.var'])
  })

  it('空文件名被拒', async () => {
    const { saveVarRating } = await import('../../renderer/src/db/repositories')
    await expect(saveVarRating('', 3)).rejects.toThrow(/必须指定包文件名/)
  })
})

describe('趋势快照', () => {
  it('首次记录写入一行；内容不变再记不新增', async () => {
    const { loadLibrarySnapshots, recordLibrarySnapshot } = await import(
      '../../renderer/src/db/repositories'
    )
    const first = await recordLibrarySnapshot({
      gameRoot: 'C:/VaM',
      total: 10,
      bytes: 1000,
      duplicateBytes: 100,
      creators: 3
    })
    expect(first).toBe(true)
    const second = await recordLibrarySnapshot({
      gameRoot: 'C:/VaM',
      total: 10,
      bytes: 1000,
      duplicateBytes: 100,
      creators: 3
    })
    expect(second).toBe(false)
    expect(await loadLibrarySnapshots('C:/VaM')).toHaveLength(1)
  })

  it('任一指标变化就新增一条', async () => {
    const { loadLibrarySnapshots, recordLibrarySnapshot } = await import(
      '../../renderer/src/db/repositories'
    )
    await recordLibrarySnapshot({
      gameRoot: 'C:/VaM',
      total: 10,
      bytes: 1000,
      duplicateBytes: 100,
      creators: 3
    })
    const added = await recordLibrarySnapshot({
      gameRoot: 'C:/VaM',
      total: 11,
      bytes: 1000,
      duplicateBytes: 100,
      creators: 3
    })
    expect(added).toBe(true)
    expect(await loadLibrarySnapshots('C:/VaM')).toHaveLength(2)
  })

  it('按库根分开：另一个根的快照不互相干扰', async () => {
    const { loadLibrarySnapshots, recordLibrarySnapshot } = await import(
      '../../renderer/src/db/repositories'
    )
    await recordLibrarySnapshot({ gameRoot: 'C:/A', total: 1, bytes: 1, duplicateBytes: 0, creators: 1 })
    await recordLibrarySnapshot({ gameRoot: 'C:/B', total: 2, bytes: 2, duplicateBytes: 0, creators: 1 })
    expect(await loadLibrarySnapshots('C:/A')).toHaveLength(1)
    expect(await loadLibrarySnapshots('C:/B')).toHaveLength(1)
  })

  it('按时间升序返回，只保留最近 limit 条', async () => {
    const { loadLibrarySnapshots } = await import('../../renderer/src/db/repositories')
    const database = openStats()
    await database.librarySnapshotTable.bulkPut(
      Array.from({ length: 5 }, (_, index) => ({
        id: `C:/VaM|${index}`,
        gameRoot: 'C:/VaM',
        takenAt: index,
        total: index,
        bytes: index,
        duplicateBytes: 0,
        creators: 1
      }))
    )
    const rows = await loadLibrarySnapshots('C:/VaM', 3)
    expect(rows.map((row) => row.takenAt)).toEqual([2, 3, 4])
  })
})
