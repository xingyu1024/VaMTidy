import { describe, expect, it } from 'vitest'
import { rankAutoSelect, assignPathSortRanks } from '@vamtidy/vam-formats'

/**
 * `capsule.autoSelect` 的通道级行为（alignment-plan A5）。
 *
 * 通道实现会把调用方给的 `pathSortRank` 全部重算（跨批不可比），并过滤掉
 * 没有 `path` 的候选项。这里只测这两条通道专属逻辑 + 端到端决策结果；
 * 纯决策规则由 `packages/vam-formats/tests/autoselect.test.ts` 覆盖。
 *
 * 通道函数本身走 Electron 的 `handle()` 注册，无法在单测里直接调用，
 * 所以把「归一化 + 计算」这两步复制成等价流程验证契约形状。
 */

interface RawCandidate {
  path: string
  size: number
  saveMatched: boolean
  deletePriority: number
}

function runChannel(
  groups: { type: string; candidates: RawCandidate[] }[],
  options: { sizePreference?: 'none' | 'largest' | 'smallest'; includeConflict?: boolean } = {}
): string[] {
  const known = new Set<string>()
  for (const group of groups) for (const candidate of group.candidates) known.add(candidate.path)
  const ranks = assignPathSortRanks([...known])
  const normalized = groups.map((group) => ({
    type: group.type,
    candidates: group.candidates.map((candidate) => ({
      ...candidate,
      pathSortRank: ranks.get(candidate.path) ?? 0
    }))
  }))
  return rankAutoSelect(normalized, {
    sizePreference: options.sizePreference ?? 'none',
    includeConflict: Boolean(options.includeConflict)
  })
}

describe('capsule.autoSelect 通道语义', () => {
  it('按保存目录保留，返回保留路径而非待删路径', () => {
    const kept = runChannel([
      {
        type: 'identical',
        candidates: [
          { path: 'C:/a/x.var', size: 10, saveMatched: false, deletePriority: 65535 },
          { path: 'C:/save/x.var', size: 10, saveMatched: true, deletePriority: 65535 }
        ]
      }
    ])
    expect(kept).toEqual(['C:/save/x.var'])
  })

  it('剔除删除目录里的候选，即使它更大', () => {
    const kept = runChannel(
      [
        {
          type: 'identical',
          candidates: [
            { path: 'C:/old/x.var', size: 900, saveMatched: false, deletePriority: 0 },
            { path: 'C:/new/x.var', size: 10, saveMatched: false, deletePriority: 65535 }
          ]
        }
      ],
      { sizePreference: 'largest' }
    )
    expect(kept).toEqual(['C:/new/x.var'])
  })

  it('跨组统一重算 pathSortRank：结果与组顺序无关', () => {
    const groupA = {
      type: 'identical',
      candidates: [
        { path: 'C:/z.var', size: 5, saveMatched: false, deletePriority: 65535 },
        { path: 'C:/a.var', size: 5, saveMatched: false, deletePriority: 65535 }
      ]
    }
    expect(runChannel([groupA])).toEqual(['C:/a.var'])
    expect(runChannel([{ ...groupA, candidates: [...groupA.candidates].reverse() }])).toEqual([
      'C:/a.var'
    ])
  })

  it('冲突组默认跳过，显式开启后才处理', () => {
    const groups = [
      {
        type: 'conflict',
        candidates: [
          { path: 'C:/a.var', size: 1, saveMatched: false, deletePriority: 65535 },
          { path: 'C:/b.var', size: 2, saveMatched: false, deletePriority: 65535 }
        ]
      }
    ]
    expect(runChannel(groups)).toEqual([])
    expect(runChannel(groups, { includeConflict: true })).toHaveLength(1)
  })
})
