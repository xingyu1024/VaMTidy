import { watch, type FSWatcher } from 'chokidar'
import { CHANNEL, PUSH } from '@vamtidy/contracts'
import { BrowserWindow } from 'electron'
import { handle } from './router'
import { WatchEventBuffer, type WatcherEventType } from '../services/watch/filter'
import { createLogger } from '../log'

const log = createLogger('FileWatcherService')

/**
 * 文件监听 —— 对齐 1.2.2 `FileWatcherService` 的语义。
 *
 * 原版实测（`dist/main/index.js`）：
 * - 只关心 **`.var`**：非 `.var` 事件直接丢弃（缩略图、预设、`.prefs` 变更不触发重扫）；
 * - 忽略 `link-packages/`、`link-folders/`、`depend/` 三个目录（软链与依赖缓存，
 *   内容变化不等于库变化）；
 * - 事件按路径去重后 **1 秒节流成批**推送（`push.fs.watcherEvents` 载荷是数组）；
 * - `watchPaths(paths)` 是「重置」语义：先全部关闭，再按新集合重建。
 *
 * 监听范围由渲染层决定（库根变化时调 `fs.watchPaths`），主进程启动不自动监听。
 * 过滤/去重规则在 `services/watch/filter.ts`（纯函数，可单测）。
 */

const watchers = new Map<string, FSWatcher>()
const buffer = new WatchEventBuffer()
let flushTimer: NodeJS.Timeout | null = null

function broadcast(events: ReturnType<WatchEventBuffer['drain']>): void {
  if (events.length === 0) return
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    win.webContents.send(PUSH.fileWatcherEvents, events)
  }
}

/** 1 秒节流成批推送（原版 `throttle(…, 1000, { trailing: true })`）。 */
function scheduleFlush(): void {
  if (flushTimer) return
  flushTimer = setTimeout(() => {
    flushTimer = null
    broadcast(buffer.drain())
  }, 1000)
}

function handleEvent(type: WatcherEventType, filePath: string): void {
  if (!buffer.push(type, filePath)) return
  scheduleFlush()
}

function startWatcher(root: string): void {
  const watcher = watch(root, {
    persistent: true,
    ignoreInitial: true,
    // 原版 depth: 99 + 1s 稳定阈值；库目录通常 3–5 层，99 等价于不限深度
    depth: 99,
    awaitWriteFinish: { stabilityThreshold: 1000, pollInterval: 100 },
    ignored: /(^|[/\\])\../
  })
  watcher.on('add', (filePath) => handleEvent('add', filePath))
  watcher.on('unlink', (filePath) => handleEvent('unlink', filePath))
  watcher.on('change', (filePath) => handleEvent('change', filePath))
  watcher.on('error', (error) => log.warn('监听错误', { root, error: String(error) }))
  watchers.set(root, watcher)
  log.info('已监听目录', { root })
}

export function registerWatcherHandlers(): void {
  handle(CHANNEL.fsAddWatchPath, (_e, root: string) => {
    if (watchers.has(root)) return true
    startWatcher(root)
    return true
  })

  handle(CHANNEL.fsRemoveWatchPath, async (_e, root: string) => {
    const watcher = watchers.get(root)
    if (!watcher) return false
    await watcher.close()
    watchers.delete(root)
    return true
  })

  /** 重置语义（原版 `FileWatcherService.reset`）：先关全部，再按新集合重建。 */
  handle(CHANNEL.fsWatchPaths, async (_e, roots: string[]) => {
    await Promise.all([...watchers.values()].map((watcher) => watcher.close()))
    watchers.clear()
    for (const root of Array.isArray(roots) ? roots : []) {
      if (typeof root === 'string' && root && !watchers.has(root)) startWatcher(root)
    }
    return [...watchers.keys()]
  })

  log.info('watch 通道已注册')
}

export async function closeAllWatchers(): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  buffer.clear()
  await Promise.all([...watchers.values()].map((watcher) => watcher.close()))
  watchers.clear()
}
