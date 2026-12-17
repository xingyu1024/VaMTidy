import 'fake-indexeddb/auto'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { CollectionDatabase } from '../../renderer/src/db/schema'
import {
  loadTagDefinitions,
  loadVarAnnotation,
  loadVarRatings,
  saveVarAnnotation,
  saveVarRating
} from '../../renderer/src/db/repositories'

/**
 * 评分标注（1.2.2 `varAnnotationTable`）的写入语义。
 *
 * 不可退让：评分 <= 0 是**删除记录**，不是存 0 —— 存 0 会让「已评分数」把它算进去。
 * 统计页的四标签计算在 `statistics-model.test.ts` 里覆盖。
 */

let db: CollectionDatabase | null = null

function open(): CollectionDatabase {
  db ??= new CollectionDatabase()
  return db
}

beforeEach(async () => {
  await open().varAnnotationTable.clear()
  await open().tagDefinitionTable.clear()
})

afterAll(async () => {
  if (db) {
    await db.delete()
    db = null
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

  it('库历史脏值（0 或越界）不被当成有效评分', async () => {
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

  it('单包评分按主干匹配（带不带 .var 都能读）', async () => {
    const { loadVarRating, saveVarRating } = await import('../../renderer/src/db/repositories')
    await saveVarRating('Acme.Dress.1.var', 3)
    expect(await loadVarRating('Acme.Dress.1.var')).toBe(3)
    expect(await loadVarRating('Acme.Dress.1')).toBe(3)
    expect(await loadVarRating('Acme.Other.1.var')).toBe(0)
  })

  it('空文件名被拒', async () => {
    const { saveVarRating } = await import('../../renderer/src/db/repositories')
    await expect(saveVarRating('', 3)).rejects.toThrow(/必须指定包文件名/)
  })

  it('完整标注（评分/标签/描述）落库并登记标签定义', async () => {
    const saved = await saveVarAnnotation('Acme.Dress.1.var', {
      rating: 4,
      tags: [' 优雅 ', '优雅', '夏日'],
      description: '常用服装'
    })
    expect(saved).toMatchObject({
      filename: 'Acme.Dress.1.var',
      rating: 4,
      tags: ['优雅', '夏日'],
      description: '常用服装'
    })
    expect(await loadVarAnnotation('Acme.Dress.1.var')).toMatchObject({
      rating: 4,
      tags: ['优雅', '夏日'],
      description: '常用服装'
    })
    const defs = await loadTagDefinitions()
    expect(defs.map((item) => item.name).sort()).toEqual(['优雅', '夏日'].sort())
    expect(defs[0].color).toMatch(/^#/)
  })

  it('清空评分保留标签/描述；三项都空才删除记录', async () => {
    await saveVarAnnotation('Acme.Dress.1.var', {
      rating: 5,
      tags: ['优雅'],
      description: '备注'
    })
    await saveVarRating('Acme.Dress.1.var', 0)
    expect(await loadVarRatings()).toEqual([])
    expect(await loadVarAnnotation('Acme.Dress.1.var')).toMatchObject({
      rating: 0,
      tags: ['优雅'],
      description: '备注'
    })

    await saveVarAnnotation('Acme.Dress.1.var', { rating: 0, tags: [], description: '' })
    expect(await loadVarAnnotation('Acme.Dress.1.var')).toMatchObject({
      rating: 0,
      tags: [],
      description: ''
    })
    expect(await open().varAnnotationTable.count()).toBe(0)
  })
})
