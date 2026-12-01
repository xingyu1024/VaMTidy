import type { BrowserBatchProgress, BrowserDownloadRequest } from '@vamtidy/contracts'

/**
 * 外部浏览器批量打开 —— 对齐 1.2.2 `browserDownloadStart`。
 *
 * 原版会在 Hub 页里收集下载链接，然后每隔 N 秒用默认浏览器打开一批
 * （`shell.openExternal`），避免一次性弹几十个标签页。真正的下载由浏览器完成，
 * 本进程不接管 `will-download`，也没有对应的下载进度。
 *
 * 与原版一致的状态机：
 * - start 先立刻打开首批，队列空了就 complete；
 * - 否则进入倒计时，每秒钟推一次 remaining；
 * - remaining 归零后打开下一批；pause/resume 只停/启计时器；
 * - skip 把当前倒计时缩到 1 秒；stop 清空全部状态。
 */

export type BrowserBatchEvent =
  | { type: 'batch'; progress: BrowserBatchProgress }
  | { type: 'tick'; remaining: number }
  | { type: 'complete' }

const DEFAULT_INTERVAL_SECONDS = 15
const DEFAULT_BATCH_SIZE = 5

function clampInteger(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.floor(parsed)))
}

export class BrowserBatchDownloader {
  private timer: NodeJS.Timeout | null = null
  private timerActive = false
  private remaining = 0
  private queue: string[] = []
  private batchSize = DEFAULT_BATCH_SIZE
  private intervalSeconds = DEFAULT_INTERVAL_SECONDS
  private indexStart = 1
  private total = 0

  constructor(
    private readonly openExternal: (url: string) => Promise<unknown>,
    private readonly onEvent: (event: BrowserBatchEvent) => void
  ) {}

  start(request: BrowserDownloadRequest): { started: number; total: number } {
    const urls = request.urls.filter((url) => typeof url === 'string' && url.length > 0)
    this.reset()
    this.queue = [...urls]
    this.total = urls.length
    this.batchSize = clampInteger(request.batchSize, DEFAULT_BATCH_SIZE, 1, 50)
    this.intervalSeconds = clampInteger(request.intervalSeconds, DEFAULT_INTERVAL_SECONDS, 1, 3600)

    if (this.queue.length > 0) {
      void this.begin()
    } else {
      this.onEvent({ type: 'complete' })
    }
    return { started: urls.length, total: urls.length }
  }

  pause(): boolean {
    this.timerActive = false
    clearTimeout(this.timer ?? undefined)
    this.timer = null
    return true
  }

  resume(): boolean {
    if (this.queue.length === 0) return false
    if (this.remaining <= 0) this.remaining = 1
    this.timerActive = true
    this.scheduleTick()
    return true
  }

  stop(): boolean {
    this.reset()
    return true
  }

  skip(): boolean {
    if (this.timer === null) return false
    this.remaining = 1
    return true
  }

  private async begin(): Promise<void> {
    try {
      await this.openNextBatch()
    } catch {
      // 单个链接打开失败不应中断整批；openNextBatch 已按顺序尝试过其余链接。
    }
    if (this.queue.length === 0) {
      this.onEvent({ type: 'complete' })
      return
    }
    this.remaining = this.intervalSeconds
    this.onEvent({ type: 'tick', remaining: this.remaining })
    this.timerActive = true
    this.scheduleTick()
  }

  private scheduleTick(): void {
    if (!this.timerActive || this.timer !== null) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.onTick()
    }, 1000)
  }

  private async onTick(): Promise<void> {
    if (!this.timerActive) return
    this.remaining--
    this.onEvent({ type: 'tick', remaining: this.remaining })
    if (this.remaining <= 0) {
      if (this.queue.length === 0) {
        this.timerActive = false
        this.onEvent({ type: 'complete' })
        return
      }
      try {
        await this.openNextBatch()
      } catch {
        // 同 begin()：继续处理队列，失败链接不阻断后续批次。
      }
      if (!this.timerActive) return
      if (this.queue.length === 0) {
        this.timerActive = false
        this.onEvent({ type: 'complete' })
        return
      }
      this.remaining = this.intervalSeconds
      this.onEvent({ type: 'tick', remaining: this.remaining })
    }
    this.scheduleTick()
  }

  private async openNextBatch(): Promise<void> {
    const batch = this.queue.splice(0, this.batchSize)
    if (batch.length === 0) return
    const indexEnd = Math.min(this.indexStart + batch.length - 1, this.total)
    for (const url of batch) {
      try {
        await this.openExternal(url)
      } catch {
        // 原版对 openExternal 失败也没有中断；继续打开其余链接。
      }
    }
    this.onEvent({
      type: 'batch',
      progress: { indexStart: this.indexStart, indexEnd, total: this.total }
    })
    this.indexStart += batch.length
  }

  private reset(): void {
    this.timerActive = false
    clearTimeout(this.timer ?? undefined)
    this.timer = null
    this.remaining = 0
    this.queue = []
    this.batchSize = DEFAULT_BATCH_SIZE
    this.intervalSeconds = DEFAULT_INTERVAL_SECONDS
    this.indexStart = 1
    this.total = 0
  }
}
