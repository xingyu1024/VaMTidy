import {
  CHANNEL,
  type TransferBatchResult,
  type TrashBatchResult,
  type TrashItemResult
} from '@vamtidy/contracts'
import { dialog, shell } from 'electron'
import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { handle } from './router'
import { getGameRoots } from '../store'
import { assertInsideAny } from '../util/path-guard'
import {
  copyFileAbortable,
  ensureParentDir,
  moveFileAbortable,
  shouldOverwrite,
  trashFileResult,
  trashFiles,
  type TrashDeps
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

type BatchResult = TransferBatchResult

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
  signal: AbortSignal,
  allowOutsideTarget = false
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
      if (!allowOutsideTarget) {
        assertInsideAny(getGameRoots(), item.to, kind === 'copy' ? '复制目标' : '移动目标')
      }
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

  /**
   * 导出 / 移动到目录：由主进程弹目录选择器，把库内文件复制（或移动）到
   * 用户选定的目录。
   *
   * 与普通 `fs.copyFiles` / `fs.moveFiles` 的区别只有两处：
   *   1. 目标允许在库根外（用户亲自选目录，语义同 `path.saveTextFile` 的保存例外）；
   *   2. 可选「同名文件」策略（覆盖 / 跳过），对应原版导出弹窗的开关。
   * 源仍然必须在库根内，且文件名只取 basename，避免渲染层借导出做任意路径写入。
   */
  const exportToFolder = async (
    kind: 'copy' | 'move',
    items: { from: string; name: string }[],
    overwrite: boolean,
    folderPath?: string
  ): Promise<BatchResult> => {
    const empty: BatchResult = { done: 0, skipped: 0, aborted: false, failed: [] }
    if (!Array.isArray(items) || items.length === 0) return empty
    const roots = getGameRoots()
    for (const item of items)
      assertInsideAny(roots, item.from, kind === 'copy' ? '导出源' : '移动源')
    let folder = typeof folderPath === 'string' ? folderPath.trim() : ''
    if (!folder) {
      const picked = await dialog.showOpenDialog({
        properties: ['openDirectory', 'createDirectory']
      })
      if (picked.canceled || !picked.filePaths[0]) return empty
      folder = picked.filePaths[0]
    }
    const targets: TransferItem[] = []
    const failed: BatchResult['failed'] = []
    let skipped = 0
    for (const item of items) {
      const name = basename(item.name)
      if (!item.name || name !== item.name || name === '.' || name === '..') {
        failed.push({ path: item.from, reason: `非法文件名：${item.name}` })
        continue
      }
      const to = join(folder, name)
      if (item.from.toLowerCase() === to.toLowerCase()) {
        skipped += 1
        continue
      }
      if (!overwrite && existsSync(to)) {
        skipped += 1
        continue
      }
      targets.push({ from: item.from, to })
    }
    if (targets.length === 0) return { ...empty, skipped, failed }
    const controller = beginBatch(kind)
    try {
      const result = await runTransfer(kind, targets, controller.signal, true)
      return {
        ...result,
        skipped: result.skipped + skipped,
        failed: [...failed, ...result.failed]
      }
    } finally {
      endBatch(kind, controller)
    }
  }

  // `folder` 由渲染层传入（原版导出弹窗自己带「目标路径 + 选择...」），
  // 缺省时回退到主进程目录选择器，兼容旧调用。
  handle(
    CHANNEL.fsCopyFilesDialog,
    (_e, items: { from: string; name: string }[], overwrite = true, folder?: string) =>
      exportToFolder('copy', items, overwrite !== false, folder)
  )

  handle(
    CHANNEL.fsMoveFilesDialog,
    (_e, items: { from: string; name: string }[], overwrite = true, folder?: string) =>
      exportToFolder('move', items, overwrite !== false, folder)
  )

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

  /**
   * 删除一律进系统回收站（对齐 1.2.2 `FsService.moveToTrash` / `moveFilesToTrash`）。
   * `trashItem` 由主进程注入，`fs-transfer` 保持零 electron 依赖。
   */
  const trashDeps: TrashDeps = { trashItem: (target) => shell.trashItem(target) }

  /** 回收站空间不足等失败在 1.2.2 里单独打 warn。 */
  const warnTrashFailures = (results: TrashItemResult[]): void => {
    for (const result of results) {
      if (result.success) continue
      const message = result.error ?? ''
      const lowered = message.toLowerCase()
      if (lowered.includes('space') || lowered.includes('disk') || lowered.includes('storage')) {
        log.warn('回收站可能空间不足', { target: result.path, error: message })
      } else {
        log.warn('删除失败', { target: result.path, error: message })
      }
    }
  }

  handle(CHANNEL.fsDeleteFile, async (_e, target: string) => {
    assertInsideAny(getGameRoots(), target, '删除目标')
    const result = await trashFileResult(target, trashDeps)
    if (!result.success) warnTrashFailures([result])
    return result.success
  })

  /** 原版 `fs.deleteFiles` 只返回「是否全部成功」的布尔值。 */
  handle(CHANNEL.fsDeleteFiles, async (_e, targets: string[]) => {
    const guarded: string[] = []
    const rejected: TrashItemResult[] = []
    for (const target of targets) {
      try {
        assertInsideAny(getGameRoots(), target, '删除目标')
        guarded.push(target)
      } catch (err) {
        rejected.push({ path: target, success: false, error: (err as Error).message })
      }
    }
    const batch = await trashFiles(guarded, trashDeps)
    warnTrashFailures([...rejected, ...batch.results])
    return batch.failureCount === 0 && rejected.length === 0
  })

  /** 原版 `fs.deleteFilesDetailed` 返回完整批次结果（逐项 `{path, success, error?}`）。 */
  handle(
    CHANNEL.fsDeleteFilesDetailed,
    async (_e, targets: string[]): Promise<TrashBatchResult> => {
      const guarded: string[] = []
      const rejected: TrashItemResult[] = []
      for (const target of targets) {
        try {
          assertInsideAny(getGameRoots(), target, '删除目标')
          guarded.push(target)
        } catch (err) {
          rejected.push({ path: target, success: false, error: (err as Error).message })
        }
      }
      const batch = await trashFiles(guarded, trashDeps)
      const results = [...rejected, ...batch.results]
      const failureCount = results.filter((result) => !result.success).length
      warnTrashFailures(results)
      return {
        success: failureCount === 0,
        results,
        successCount: results.length - failureCount,
        failureCount
      }
    }
  )

  log.info('fs 写通道已注册')
}

export { shouldOverwrite }
