import { describe, expect, it } from 'vitest'
import {
  assignPathSortRanks,
  DELETE_PRIORITY_NONE,
  rankAutoSelect,
  type AutoSelectCandidate,
  type AutoSelectGroup
} from '../src/autoselect/rank'

/**
 * 自动选择决策顺序（alignment-plan A5 / capability-design §4.2）。
 * 每条用例对应顺序里的一条规则，防止后续「优化」把顺序改回去。
 */

function candidate(
  path: string,
  overrides: Partial<AutoSelectCandidate> = {}
): AutoSelectCandidate {
  return {
    path,
    size: 100,
    saveMatched: false,
    deletePriority: DELETE_PRIORITY_NONE,
    pathSortRank: 0,
    ...overrides
  }
}

function group(candidates: AutoSelectCandidate[], type = 'duplicate'): AutoSelectGroup {
  return { type, candidates }
}

describe('rankAutoSelect 决策顺序', () => {
  it('conflict 组默认整组跳过', () => {
    const groups = [group([candidate('a'), candidate('b')], 'conflict')]
    expect(rankAutoSelect(groups, { sizePreference: 'none', includeConflict: false })).toEqual([])
    expect(rankAutoSelect(groups, { sizePreference: 'none', includeConflict: true })).toHaveLength(
      1
    )
  })

  it('saveMatched 优先于「不在删除目录」', () => {
    const saved = candidate('saved', { saveMatched: true, deletePriority: 0, pathSortRank: 9 })
    const kept = candidate('kept', { deletePriority: DELETE_PRIORITY_NONE, pathSortRank: 0 })
    const result = rankAutoSelect([group([saved, kept])], {
      sizePreference: 'none',
      includeConflict: false
    })
    expect(result).toEqual(['saved'])
  })

  it('没有 saveMatched 时，剔除待删目录里的候选', () => {
    const inDelete = candidate('delete-me', { deletePriority: 1, size: 999 })
    const other = candidate('other', { size: 1, pathSortRank: 5 })
    expect(
      rankAutoSelect([group([inDelete, other])], {
        sizePreference: 'largest',
        includeConflict: false
      })
    ).toEqual(['other'])
  })

  it('裁剪为空（全在待删目录）时用全组，不丢组', () => {
    const a = candidate('a', { deletePriority: 0, size: 10 })
    const b = candidate('b', { deletePriority: 1, size: 20 })
    expect(
      rankAutoSelect([group([a, b])], { sizePreference: 'largest', includeConflict: false })
    ).toEqual(['b'])
  })

  it('先裁剪再比容量：largest 不会选出待删目录里更大的文件', () => {
    // 只有 delete-one 在待删目录（size 大），其余都不在
    const inDelete = candidate('in-delete', { deletePriority: 0, size: 5000 })
    const small = candidate('small', { size: 10 })
    const medium = candidate('medium', { size: 20 })
    expect(
      rankAutoSelect([group([inDelete, small, medium])], {
        sizePreference: 'largest',
        includeConflict: false
      })
    ).toEqual(['medium'])
  })

  it('容量相同或 none 时按 pathSortRank 兜底', () => {
    const late = candidate('z', { pathSortRank: 7 })
    const early = candidate('a', { pathSortRank: 1 })
    expect(
      rankAutoSelect([group([late, early])], { sizePreference: 'none', includeConflict: false })
    ).toEqual(['a'])
    expect(
      rankAutoSelect([group([late, early])], { sizePreference: 'largest', includeConflict: false })
    ).toEqual(['a'])
  })

  it('空组与空输入返回空数组', () => {
    expect(rankAutoSelect([], { sizePreference: 'none', includeConflict: false })).toEqual([])
    expect(rankAutoSelect([group([])], { sizePreference: 'none', includeConflict: false })).toEqual(
      []
    )
  })

  it('每组最多产出一个结果（不会出现「跑完还剩重复」）', () => {
    const groups = [
      group([candidate('a'), candidate('b'), candidate('c')]),
      group([candidate('d'), candidate('e')])
    ]
    expect(
      rankAutoSelect(groups, { sizePreference: 'smallest', includeConflict: false })
    ).toHaveLength(2)
  })
})

describe('assignPathSortRanks', () => {
  it('去重后按字典序给唯一名次', () => {
    const ranks = assignPathSortRanks(['C:/b', 'C:/a', 'C:/b', 'C:/c'])
    expect(ranks.get('C:/a')).toBe(0)
    expect(ranks.get('C:/b')).toBe(1)
    expect(ranks.get('C:/c')).toBe(2)
    expect(ranks.size).toBe(3)
  })
})
