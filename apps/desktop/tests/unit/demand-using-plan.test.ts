import 'fake-indexeddb/auto'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { getDemandDatabase } from '../../renderer/src/db/schema'
import {
  clearDemandIndex,
  loadDemand,
  saveDemand,
  saveUsingPlans
} from '../../renderer/src/db/repositories'

/**
 * 按需启动「使用中方案」持久化。
 *
 * 原版按库根写 `demandUsingPlanTable`；本仓此前只把勾选放在内存，切页即丢。
 * 关键语义：按库根隔离、取消勾选后删旧行、重复保存幂等。
 */

const groups = [{ id: 'g1', name: '常用' }]
const plans = [
  { id: 'p1', name: '方案一', groupId: 'g1', createdAt: 1 },
  { id: 'p2', name: '方案二', groupId: 'g1', createdAt: 2 }
]

beforeEach(async () => {
  await clearDemandIndex()
})

afterAll(async () => {
  await getDemandDatabase().delete()
})

describe('demand using plans', () => {
  it('round-trips selected plans per game root', async () => {
    await saveDemand(groups, plans)
    await saveUsingPlans('C:/VaM-A', ['p1', 'p2'])
    await saveUsingPlans('C:/VaM-B', ['p2'])

    expect((await loadDemand('C:/VaM-A')).usingPlanIds.sort()).toEqual(['p1', 'p2'])
    expect((await loadDemand('C:/VaM-B')).usingPlanIds).toEqual(['p2'])
    expect((await loadDemand('C:/VaM-C')).usingPlanIds).toEqual([])
  })

  it('replaces the old rows so unchecking persists', async () => {
    await saveDemand(groups, plans)
    await saveUsingPlans('C:/VaM-A', ['p1', 'p2'])
    await saveUsingPlans('C:/VaM-A', ['p2'])
    expect((await loadDemand('C:/VaM-A')).usingPlanIds).toEqual(['p2'])
    await saveUsingPlans('C:/VaM-A', [])
    expect((await loadDemand('C:/VaM-A')).usingPlanIds).toEqual([])
  })
})
