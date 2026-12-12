import { TRASH_MISSING_ERROR, type TrashBatchResult } from '@vamtidy/contracts'

/**
 * 已从磁盘消失的路径：成功进回收站，或文件本来就不存在。
 * 这两种情况都该从列表与索引里移除（1.2.2 渲染层同口径）。
 */
export function trashRemovedPaths(result: TrashBatchResult): string[] {
  return result.results
    .filter((item) => item.success || item.error === TRASH_MISSING_ERROR)
    .map((item) => item.path)
}

/** 真正失败的路径（不含「文件不存在」）。 */
export function trashFailedPaths(result: TrashBatchResult): string[] {
  return result.results
    .filter((item) => !item.success && item.error !== TRASH_MISSING_ERROR)
    .map((item) => item.path)
}
