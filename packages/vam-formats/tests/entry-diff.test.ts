import { describe, expect, it } from 'vitest'
import { diffEntries, MAX_DIFF_ENTRIES_PER_SIDE } from '../src/diff/entry-diff'

/**
 * VAR 差异对比纯函数（capability-design.md §3，对齐 1.2.2 var-diff-v1 ABI 语义）：
 * 按 path 建两表；只在 A → removed；只在 B → added；
 * 都在且 size 或 crc 不同 → modified；全等 → unchanged 计数。
 * 三类结果各自按 path localeCompare 排序。
 */

function entry(path: string, size = 10, crc = 0x1234): { path: string; size: number; crc: number } {
  return { path, size, crc }
}

describe('diffEntries 集合差异', () => {
  it('只在 B 侧的条目记为 added，携带 sizeB/crcB', () => {
    const result = diffEntries([], [entry('Custom/new.json', 42, 0xabcd)])
    expect(result.added).toEqual([
      { path: 'Custom/new.json', status: 'added', sizeB: 42, crcB: 0xabcd }
    ])
    expect(result.removed).toEqual([])
    expect(result.modified).toEqual([])
    expect(result.unchanged).toBe(0)
  })

  it('只在 A 侧的条目记为 removed，携带 sizeA/crcA', () => {
    const result = diffEntries([entry('Custom/old.json', 7, 0x99)], [])
    expect(result.removed).toEqual([
      { path: 'Custom/old.json', status: 'removed', sizeA: 7, crcA: 0x99 }
    ])
    expect(result.added).toEqual([])
    expect(result.modified).toEqual([])
    expect(result.unchanged).toBe(0)
  })

  it('同 size 不同 crc 记为 modified', () => {
    const result = diffEntries([entry('a.json', 10, 1)], [entry('a.json', 10, 2)])
    expect(result.modified).toEqual([
      { path: 'a.json', status: 'modified', sizeA: 10, sizeB: 10, crcA: 1, crcB: 2 }
    ])
    expect(result.unchanged).toBe(0)
  })

  it('同 crc 不同 size 也记为 modified', () => {
    const result = diffEntries([entry('a.json', 10, 1)], [entry('a.json', 11, 1)])
    expect(result.modified).toEqual([
      { path: 'a.json', status: 'modified', sizeA: 10, sizeB: 11, crcA: 1, crcB: 1 }
    ])
  })

  it('size 与 crc 全等只计 unchanged，不产生明细', () => {
    const result = diffEntries(
      [entry('a.json'), entry('b.json')],
      [entry('a.json'), entry('b.json')]
    )
    expect(result.unchanged).toBe(2)
    expect(result.added).toEqual([])
    expect(result.removed).toEqual([])
    expect(result.modified).toEqual([])
  })

  it('两侧都为空集时结果全空', () => {
    const result = diffEntries([], [])
    expect(result).toEqual({ unchanged: 0, added: [], removed: [], modified: [] })
  })

  it('混合场景：added/removed/modified/unchanged 同时存在且计数正确', () => {
    const a = [
      entry('same.json', 5, 5),
      entry('gone.json', 1, 1),
      entry('changed.json', 2, 2)
    ]
    const b = [
      entry('same.json', 5, 5),
      entry('fresh.json', 3, 3),
      entry('changed.json', 2, 9)
    ]
    const result = diffEntries(a, b)
    expect(result.unchanged).toBe(1)
    expect(result.added.map((x) => x.path)).toEqual(['fresh.json'])
    expect(result.removed.map((x) => x.path)).toEqual(['gone.json'])
    expect(result.modified.map((x) => x.path)).toEqual(['changed.json'])
  })

  it('三类明细各自按 path localeCompare 排序', () => {
    const a = [entry('z.json', 1, 1), entry('a.json', 1, 1), entry('m.json', 1, 1)]
    const b = [entry('z.json', 1, 2), entry('a.json', 1, 2), entry('m.json', 1, 2)]
    const result = diffEntries(a, b)
    expect(result.modified.map((x) => x.path)).toEqual(['a.json', 'm.json', 'z.json'])

    const added = diffEntries([], [entry('c'), entry('a'), entry('b')])
    expect(added.added.map((x) => x.path)).toEqual(['a', 'b', 'c'])

    const removed = diffEntries([entry('c'), entry('a'), entry('b')], [])
    expect(removed.removed.map((x) => x.path)).toEqual(['a', 'b', 'c'])
  })

  it('同侧出现重复 path 时以最后一条为准（与 Map 建表语义一致）', () => {
    const result = diffEntries(
      [entry('dup.json', 1, 1), entry('dup.json', 2, 2)],
      [entry('dup.json', 2, 2)]
    )
    expect(result.unchanged).toBe(1)
    expect(result.modified).toEqual([])
  })

  it('单侧条目数超过 50000 上限时抛错（与原版一致）', () => {
    const many = Array.from({ length: MAX_DIFF_ENTRIES_PER_SIDE + 1 }, (_, i) =>
      entry(`e${i}.json`)
    )
    expect(() => diffEntries(many, [])).toThrow('50000')
    expect(() => diffEntries([], many)).toThrow('50000')
  })

  it('恰好 50000 条不抛错', () => {
    const many = Array.from({ length: MAX_DIFF_ENTRIES_PER_SIDE }, (_, i) => entry(`e${i}.json`))
    const result = diffEntries(many, many)
    expect(result.unchanged).toBe(MAX_DIFF_ENTRIES_PER_SIDE)
  })

  it('不修改输入数组', () => {
    const a = [entry('b'), entry('a')]
    const b = [entry('c')]
    const snapshotA = [...a]
    const snapshotB = [...b]
    diffEntries(a, b)
    expect(a).toEqual(snapshotA)
    expect(b).toEqual(snapshotB)
  })
})