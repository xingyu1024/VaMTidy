import { describe, expect, it } from 'vitest'
import type { VarDiffBatchItem, VarDiffCounts, VarDiffResult } from '@vamtidy/contracts'
import { groupsWithoutStructuralDiff } from '../../renderer/src/utils/sweep-structural'

function diff(counts: Partial<VarDiffCounts>): VarDiffResult {
  return {
    totalA: 1,
    totalB: 1,
    fileSizeA: 0,
    fileSizeB: 0,
    added: [],
    removed: [],
    modified: [],
    unchanged: 1,
    summary: {
      addedCount: 0,
      removedCount: 0,
      modifiedCount: 0,
      unchangedCount: 1,
      ...counts
    }
  }
}

describe('重复组结构检查判定', () => {
  it('所有对比对都无 added/removed/modified 时标记', () => {
    const batch: VarDiffBatchItem[] = [diff({}), diff({})]
    expect([...groupsWithoutStructuralDiff(['g1', 'g2'], batch)]).toEqual(['g1', 'g2'])
  })

  it('任一对存在差异则整组不标记', () => {
    const batch: VarDiffBatchItem[] = [diff({}), diff({ modifiedCount: 1 })]
    expect([...groupsWithoutStructuralDiff(['g1', 'g1'], batch)]).toEqual([])
  })

  it('任一对读取失败则整组不标记（不误判为无差异）', () => {
    const batch: VarDiffBatchItem[] = [diff({}), { error: 'bad zip' }]
    expect([...groupsWithoutStructuralDiff(['g1', 'g1'], batch)]).toEqual([])
  })

  it('同组多个对比对全部通过才标记', () => {
    const batch: VarDiffBatchItem[] = [diff({}), diff({}), { error: 'x' }]
    expect([...groupsWithoutStructuralDiff(['g1', 'g1', 'g2'], batch)]).toEqual(['g1'])
  })
})
