import type { VarDiffAdded, VarDiffModified, VarDiffRemoved } from '@vamtidy/contracts'

/**
 * VAR 条目集合差异（纯函数，零 IO）。
 *
 * 语义对齐 1.2.2 var-diff-v1 胶囊 ABI（membership-paywall.md §4.5.3）：
 * 输入只有 path/size/crc（ZIP 中央目录自带），不解压内容。
 * 按 path 建两表：只在 A → removed；只在 B → added；
 * 都在且 size 或 crc 不同 → modified；全等 → unchanged 计数。
 * 三类明细各自按 path localeCompare 排序。
 *
 * 同侧出现重复 path 时以最后一条为准（Map 建表语义，与原版
 * sha256(path) → path 映射的覆盖行为一致）。
 */

export interface DiffEntryKey {
  path: string
  size: number
  crc: number
}

export interface EntryDiffResult {
  unchanged: number
  added: VarDiffAdded[]
  removed: VarDiffRemoved[]
  modified: VarDiffModified[]
}

/** 原版 WASM 的单侧条目上限，超出直接抛错。 */
export const MAX_DIFF_ENTRIES_PER_SIDE = 50_000

function byPath(entries: readonly DiffEntryKey[]): Map<string, DiffEntryKey> {
  const map = new Map<string, DiffEntryKey>()
  for (const entry of entries) map.set(entry.path, entry)
  return map
}

function comparePath(a: { path: string }, b: { path: string }): number {
  return a.path.localeCompare(b.path)
}

export function diffEntries(
  a: readonly DiffEntryKey[],
  b: readonly DiffEntryKey[]
): EntryDiffResult {
  if (a.length > MAX_DIFF_ENTRIES_PER_SIDE || b.length > MAX_DIFF_ENTRIES_PER_SIDE) {
    throw new Error('VAR 条目数量超过对比上限（每个文件最多 50000 条）')
  }
  const sideA = byPath(a)
  const sideB = byPath(b)

  let unchanged = 0
  const added: VarDiffAdded[] = []
  const removed: VarDiffRemoved[] = []
  const modified: VarDiffModified[] = []

  for (const [path, entryA] of sideA) {
    const entryB = sideB.get(path)
    if (!entryB) {
      removed.push({ path, status: 'removed', sizeA: entryA.size, crcA: entryA.crc })
      continue
    }
    if (entryA.size === entryB.size && entryA.crc === entryB.crc) {
      unchanged += 1
      continue
    }
    modified.push({
      path,
      status: 'modified',
      sizeA: entryA.size,
      sizeB: entryB.size,
      crcA: entryA.crc,
      crcB: entryB.crc
    })
  }
  for (const [path, entryB] of sideB) {
    if (!sideA.has(path)) {
      added.push({ path, status: 'added', sizeB: entryB.size, crcB: entryB.crc })
    }
  }

  added.sort(comparePath)
  removed.sort(comparePath)
  modified.sort(comparePath)
  return { unchanged, added, removed, modified }
}
