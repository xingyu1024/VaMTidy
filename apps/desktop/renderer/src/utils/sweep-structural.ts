import type { VarDiffBatchItem } from '@vamtidy/contracts'

/**
 * 结构检查判定（1.2.2 `markNoStructDiff`）：
 * 每对文件的差异结果里 added/removed/modified 全为 0 才算「无结构差异」；
 * 任一对读取失败或存在差异，该组都不标记。
 *
 * `taskGroupIds` 与 `batch` 一一对应（同一组的多个对比对重复出现组 id）。
 */
export function groupsWithoutStructuralDiff(
  taskGroupIds: readonly string[],
  batch: readonly VarDiffBatchItem[]
): Set<string> {
  const state = new Map<string, { hasDiff: boolean; failed: boolean }>()
  taskGroupIds.forEach((groupId, index) => {
    const current = state.get(groupId) ?? { hasDiff: false, failed: false }
    const entry = batch[index]
    if (!entry || 'error' in entry) {
      current.failed = true
    } else {
      const summary = entry.summary
      if (summary.addedCount + summary.removedCount + summary.modifiedCount > 0) {
        current.hasDiff = true
      }
    }
    state.set(groupId, current)
  })
  const marked = new Set<string>()
  for (const [groupId, info] of state) {
    if (!info.failed && !info.hasDiff) marked.add(groupId)
  }
  return marked
}
