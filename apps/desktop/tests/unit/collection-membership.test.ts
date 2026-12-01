import 'fake-indexeddb/auto'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { getCollectionDatabase } from '../../renderer/src/db/schema'
import {
  addFilenamesToCollections,
  clearCollections,
  loadCollections,
  removeFilenameFromCollection,
  saveCollections,
  type CollectionGroupView,
  type CollectionView
} from '../../renderer/src/db/repositories'

/**
 * 合集成员关系（Var 页「加入合集」与合集详情「移除」）。
 *
 * 成员表以 `varFilename` 建主键 `${collectionId}::${varFilename}`，所以同一
 * 文件重复加入必须幂等；只增不删的语义也不能把未选中的合集顺手清空。
 */

const groups: CollectionGroupView[] = [
  { id: 'g-ungrouped', name: '未分组', builtin: true }
]

function seed(itemsA: string[], itemsB: string[]): CollectionView[] {
  return [
    { id: 'c-a', name: 'A', groupId: 'g-ungrouped', items: itemsA, updatedAt: 1 },
    { id: 'c-b', name: 'B', groupId: 'g-ungrouped', items: itemsB, updatedAt: 2 }
  ]
}

beforeEach(async () => {
  await clearCollections()
})

afterAll(async () => {
  await getCollectionDatabase().delete()
})

describe('collection membership', () => {
  it('adds missing members to selected collections and is idempotent', async () => {
    await saveCollections(groups, seed(['a.var'], []))

    const first = await addFilenamesToCollections(['c-a', 'c-b'], ['a.var', 'b.var'])
    expect(first).toEqual({ collections: 2, added: 3 })

    let data = await loadCollections()
    expect(data.collections.find((item) => item.id === 'c-a')?.items).toEqual(['a.var', 'b.var'])
    expect(data.collections.find((item) => item.id === 'c-b')?.items).toEqual(['a.var', 'b.var'])

    const second = await addFilenamesToCollections(['c-a', 'c-b'], ['a.var', 'b.var'])
    expect(second).toEqual({ collections: 0, added: 0 })

    data = await loadCollections()
    expect(data.collections.every((item) => item.items.length === 2)).toBe(true)
  })

  it('leaves unselected collections alone and removes one member', async () => {
    await saveCollections(groups, seed(['a.var'], ['b.var']))

    await addFilenamesToCollections(['c-a'], ['c.var'])
    const data = await loadCollections()
    expect(data.collections.find((item) => item.id === 'c-b')?.items).toEqual(['b.var'])

    expect(await removeFilenameFromCollection('c-a', 'a.var')).toBe(true)
    expect(await removeFilenameFromCollection('c-a', 'missing.var')).toBe(false)
    const after = await loadCollections()
    expect(after.collections.find((item) => item.id === 'c-a')?.items).toEqual(['c.var'])
  })

  it('ignores empty selections', async () => {
    await saveCollections(groups, seed(['a.var'], []))
    expect(await addFilenamesToCollections([], ['a.var'])).toEqual({ collections: 0, added: 0 })
    expect(await addFilenamesToCollections(['c-a'], [])).toEqual({ collections: 0, added: 0 })
  })
})
