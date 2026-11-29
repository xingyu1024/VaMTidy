import { CHANNEL, AppError, ERROR_CODE } from '@vamtidy/contracts'
import { handle } from './router'
import { createLogger } from '../log'

const log = createLogger('DownloadHandler')

/**
 * 下载队列。完整实现（断点续传、限速、并发）留给下载域轮次；
 * 本轮先把通道形状与事件契约固定下来，避免 UI 依赖缺口。
 */

interface DownloadTask {
  url: string
  targetDir: string
  fileName?: string
  state: 'queued' | 'running' | 'paused' | 'stopped' | 'done' | 'failed'
  progress: number
}

const queue: DownloadTask[] = []

export function registerDownloadHandlers(): void {
  handle(CHANNEL.downloadGetInfo, () => ({
    total: queue.length,
    completed: queue.filter((t) => t.state === 'done').length,
    failed: queue.filter((t) => t.state === 'failed').length,
    skipped: 0,
    state: queue.some((t) => t.state === 'running') ? 'running' : 'idle'
  }))

  handle(CHANNEL.downloadStart, () => {
    throw new AppError(
      ERROR_CODE.notImplemented,
      '下载功能尚未实现',
      'HTTP 下载管线在下载域轮次实现；当前可用「打开 Hub 页面」手动下载'
    )
  })

  handle(CHANNEL.downloadPause, () => true)
  handle(CHANNEL.downloadResume, () => true)
  handle(CHANNEL.downloadStop, () => true)
  handle(CHANNEL.downloadSkip, () => true)
  handle(CHANNEL.downloadCancel, () => true)
  handle(CHANNEL.downloadVarFiles, () => ({ started: 0 }))

  log.info('download 通道已注册（实现待补）')
}
