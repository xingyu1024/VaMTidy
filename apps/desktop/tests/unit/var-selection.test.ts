import { describe, expect, it } from 'vitest'
import {
  deselectInFilter,
  invertSelection,
  selectAllInFilter
} from '../../renderer/src/utils/var-selection'

const FILTERED = ['C:/lib/a.var', 'C:/lib/b.var']

describe('VAR 文件页选择语义', () => {
  it('全选并入筛选集，保留筛选集之外的已选', () => {
    const selected = new Set(['C:/lib/outside.var', 'C:/lib/a.var'])
    expect([...selectAllInFilter(selected, FILTERED)].sort()).toEqual([
      'C:/lib/a.var',
      'C:/lib/b.var',
      'C:/lib/outside.var'
    ])
  })

  it('反选只翻转筛选集内，筛选集之外原样保留', () => {
    const selected = new Set(['C:/lib/a.var', 'C:/lib/outside.var'])
    expect([...invertSelection(selected, FILTERED)].sort()).toEqual([
      'C:/lib/b.var',
      'C:/lib/outside.var'
    ])
  })

  it('反选可逆：同一筛选集连续两次回到原集合', () => {
    const selected = new Set(['C:/lib/a.var', 'C:/lib/outside.var'])
    const once = invertSelection(selected, FILTERED)
    expect([...invertSelection(once, FILTERED)].sort()).toEqual([...selected].sort())
  })

  it('取消选择只移除筛选集内的路径', () => {
    const selected = new Set(['C:/lib/a.var', 'C:/lib/b.var', 'C:/lib/outside.var'])
    expect([...deselectInFilter(selected, FILTERED)]).toEqual(['C:/lib/outside.var'])
  })

  it('空筛选集不改变已选', () => {
    const selected = new Set(['C:/lib/a.var'])
    expect([...selectAllInFilter(selected, [])]).toEqual(['C:/lib/a.var'])
    expect([...invertSelection(selected, [])]).toEqual(['C:/lib/a.var'])
    expect([...deselectInFilter(selected, [])]).toEqual(['C:/lib/a.var'])
  })
})
