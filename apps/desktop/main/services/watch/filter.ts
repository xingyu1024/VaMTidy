/**
 * 文件监听的事件过滤与去重（零 electron 依赖，可单测）。
 *
 * 语义来自 1.2.2 `FileWatcherService` 实测：
 * - 只保留 `.var` 事件（缩略图/预设/`.prefs` 变更不触发重扫）；
 * - 忽略软链目录 `link-packages/`、`link-folders/` 与依赖缓存 `depend/`；
 * - 同一路径在节流窗口内只保留最后一次事件。
 */

export type WatcherEventType = 'add' | 'unlink' | 'change'

export interface WatcherEvent {
  type: WatcherEventType
  path: string
}

/** 原版 `isIgnoredPath`：软链与依赖缓存目录不算库内容变化。 */
export function isIgnoredWatchPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/').toLowerCase()
  return (
    normalized.includes('/link-packages/') ||
    normalized.endsWith('/link-packages') ||
    normalized.includes('/link-folders/') ||
    normalized.endsWith('/link-folders') ||
    normalized.includes('/depend/') ||
    normalized.endsWith('/depend')
  )
}

/** 该路径的事件是否需要上报（只看 `.var`，且不在忽略目录）。 */
export function shouldReportWatchEvent(filePath: string): boolean {
  if (typeof filePath !== 'string' || filePath === '') return false
  if (isIgnoredWatchPath(filePath)) return false
  return filePath.toLowerCase().endsWith('.var')
}

/**
 * 事件缓冲：按路径去重（后到覆盖先到），`drain()` 取出并清空。
 *
 * 原版用 lodash `throttle(…, 1000, { trailing: true })` 做 1 秒成批推送；
 * 定时器由调用方持有，这里只负责缓冲语义，便于单测。
 */
export class WatchEventBuffer {
  private readonly pending = new Map<string, WatcherEvent>()

  push(type: WatcherEventType, filePath: string): boolean {
    if (!shouldReportWatchEvent(filePath)) return false
    this.pending.set(filePath, { type, path: filePath })
    return true
  }

  get size(): number {
    return this.pending.size
  }

  drain(): WatcherEvent[] {
    const events = [...this.pending.values()]
    this.pending.clear()
    return events
  }

  clear(): void {
    this.pending.clear()
  }
}
