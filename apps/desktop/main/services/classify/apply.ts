import { stat } from 'node:fs/promises'
import type {
  ClassifyApplyFailure,
  ClassifyApplyMove,
  ClassifyApplyResult
} from '@vamtidy/contracts'
import { pathKey } from '../../util/path-guard'
import { ensureParentDir, moveFileAbortable } from '../fs-transfer'

/**
 * 自动分类方案执行（K-5）——文件系统副作用集中在这里，可单测。
 *
 * 两条硬约束：
 *   1. **绝不覆盖**：目标已存在就记为 conflict，交由用户先清理；
 *      `fs.rename` 在 Windows 上会静默替换同名文件，不能依赖它。
 *   2. **dryRun 与真实执行同形**：预演只读 stat，返回相同的计数/失败结构，
 *      UI 能用同一套渲染逻辑先给用户看再落盘。
 */

export interface ClassifyApplyDeps {
  exists: (path: string) => Promise<boolean>
  ensureParent: (target: string) => Promise<void>
  move: (from: string, to: string) => Promise<void>
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

const defaultDeps: ClassifyApplyDeps = {
  exists,
  ensureParent: ensureParentDir,
  move: (from, to) => moveFileAbortable(from, to)
}

export interface ClassifyApplyOutcome extends ClassifyApplyResult {
  /** 已移动（dryRun 时为可移动）的条目，供调用方写台账。 */
  succeeded: ClassifyApplyMove[]
}

export async function applyClassifyMoves(
  moves: readonly ClassifyApplyMove[],
  dryRun: boolean,
  deps: ClassifyApplyDeps = defaultDeps,
  onProgress?: (done: number, total: number, current: string) => void
): Promise<ClassifyApplyOutcome> {
  const failed: ClassifyApplyFailure[] = []
  const succeeded: ClassifyApplyMove[] = []
  const claimedTargets = new Set<string>()
  let moved = 0
  let skipped = 0

  for (const [index, move] of moves.entries()) {
    onProgress?.(index + 1, moves.length, move.filePath)
    const fromKey = pathKey(move.filePath)
    const toKey = pathKey(move.to)

    if (fromKey === toKey) {
      skipped += 1
      continue
    }
    if (claimedTargets.has(toKey)) {
      failed.push({ filePath: move.filePath, reason: 'conflict', message: '多个源指向同一目标' })
      continue
    }
    claimedTargets.add(toKey)

    try {
      if (!(await deps.exists(move.filePath))) {
        failed.push({ filePath: move.filePath, reason: 'missing' })
        continue
      }
      if (await deps.exists(move.to)) {
        failed.push({ filePath: move.filePath, reason: 'conflict' })
        continue
      }
      if (dryRun) {
        moved += 1
        succeeded.push(move)
        continue
      }
      await deps.ensureParent(move.to)
      await deps.move(move.filePath, move.to)
      moved += 1
      succeeded.push(move)
    } catch (error) {
      failed.push({
        filePath: move.filePath,
        reason: 'error',
        message: error instanceof Error ? error.message : String(error)
      })
    }
  }

  return { dryRun, total: moves.length, moved, skipped, failed, succeeded }
}
