import { CHANNEL } from '@vamtidy/contracts'
import { handle } from './router'
import { getGameRoots } from '../store'
import { assertInsideAny } from '../util/path-guard'
import {
  copyFileAbortable,
  ensureParentDir,
  moveFileAbortable,
  removeFileIfExists,
  shouldOverwrite
} from '../services/fs-transfer'
import { createLogger } from '../log'

const log = createLogger('CommonHandler')

/**
 * 写操作：复制 / 移动 / 删除。全部经库根守卫，并支持真正的中断。
 *
 * 回归（P1）：`fsCopyFilesAbort` / `fsMoveFilesAbort` 早期只往一个 Set 里
 * 记了个标记，执行循环从不检查，UI 点「取消」后进度条会一直转。
 * 现在每条批次持有自己的 AbortController，取消信号真正传进 I/O。
 */

interface TransferItem {
  from: string
  to: string
}

interface BatchResult {
  /** 成功条数（取消时是已完成的部分） */
  done: number
  /** 因取消而没做的条数 */
  skipped: number
  /** 是否发生了取消 */
  aborted: boolean
  failed: { path: string; reason: string }[]
}

/** 当前在跑的复制/移动批次；同一时刻只允许一条（与原版串行队列一致）。 */
const active = {
  copy: null as AbortController | null,
  move: null as AbortController | null
}

function beginBatch(kind: 'copy' | 'move'): AbortController {
  // 上一条还没结束就收到新批次：先中断旧的，避免两条同时写同一目录。
  active[kind]?.abort()
  const controller = new AbortController()
  active[kind] = controller
  return controller
}

function endBatch(kind: 'copy' | 'move', controller: AbortController): void {
  if (active[kind] === controller) active[kind] = null
}

async function runTransfer(
  kind: 'copy' | 'move',
  items: TransferItem[],
  signal: AbortSignal
): Promise<BatchResult> {
  let done = 0
  let skipped = 0
  const failed: { path: string; reason: string }[] = []

  for (const [index, item] of items.entries()) {
    if (signal.aborted) {
      skipped += items.length - index
      break
    }
    try {
      if (kind === 'move') {
        assertInsideAny(getGameRoots(), item.from, '移动源')
        assertInsideAny(getGameRoots(), item.to, '移动目标')
      }
      assertInsideAny(getGameRoots(), item.to, kind === 'copy' ? '复制目标' : '移动目标')
      await ensureParentDir(item.to)
      if (kind === 'copy') {
        await copyFileAbortable(item.from, item.to, signal)
      } else {
        await moveFileAbortable(item.from, item.to, signal)
      }
      done += 1
    } catch (error) {
      if (signal.aborted) {
        skipped += items.length - index
        break
      }
      failed.push({ path: item.from, reason: (error as Error).message })
    }
  }

  return { done, skipped, aborted: signal.aborted, failed }
}

export function registerFsWriteHandlers(): void {
  handle(CHANNEL.fsCopyFiles, async (_e, items: TransferItem[]): Promise<BatchResult> => {
    const controller = beginBatch('copy')
    try {
      return await runTransfer('copy', items, controller.signal)
    } finally {
      endBatch('copy', controller)
    }
  })

  handle(CHANNEL.fsCopyFilesAbort, () => {
    const controller = active.copy
    if (!controller) return { aborted: false, reason: 'no-active-batch' }
    controller.abort()
    return { aborted: true }
  })

  handle(CHANNEL.fsCopyFilesDialog, async (_e, items: TransferItem[]) => {
    // 无对话框版本：直接执行，UI 侧负责挑选目标目录
    const controller = beginBatch('copy')
    try {
      const result = await runTransfer('copy', items, controller.signal)
      return { copied: result.done, failed: result.failed.length + result.skipped }
    } finally {
      endBatch('copy', controller)
    }
  })

  handle(CHANNEL.fsMoveFiles, async (_e, items: TransferItem[]): Promise<BatchResult> => {
    const controller = beginBatch('move')
    try {
      return await runTransfer('move', items, controller.signal)
    } finally {
      endBatch('move', controller)
    }
  })

  handle(CHANNEL.fsMoveFilesAbort, () => {
    const controller = active.move
    if (!controller) return { aborted: false, reason: 'no-active-batch' }
    controller.abort()
    return { aborted: true }
  })

  handle(CHANNEL.fsDeleteFile, async (_e, target: string) => {
    assertInsideAny(getGameRoots(), target, '删除目标')
    return removeFileIfExists(target)
  })

  handle(CHANNEL.fsDeleteFiles, async (_e, targets: string[]) => {
    let deleted = 0
    let missing = 0
    for (const target of targets) {
      try {
        assertInsideAny(getGameRoots(), target, '删除目标')
        if (await removeFileIfExists(target)) deleted += 1
        else missing += 1
      } catch (err) {
        log.warn('删除失败', { target, error: (err as Error).message })
      }
    }
    return { deleted, missing, total: targets.length }
  })

  handle(CHANNEL.fsDeleteFilesDetailed, async (_e, targets: string[]) => {
    const results: { path: string; ok: boolean; missing?: boolean; reason?: string }[] = []
    for (const target of targets) {
      try {
        assertInsideAny(getGameRoots(), target, '删除目标')
        const removed = await removeFileIfExists(target)
        results.push(removed ? { path: target, ok: true } : { path: target, ok: false, missing: true })
      } catch (err) {
        results.push({ path: target, ok: false, reason: (err as Error).message })
      }
    }
    return results
  })

  log.info('fs 写通道已注册')
}

export { shouldOverwrite }
