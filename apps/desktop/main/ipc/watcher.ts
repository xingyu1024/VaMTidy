import { watch, type FSWatcher } from 'chokidar'
import { CHANNEL, PUSH } from '@vamtidy/contracts'
import { BrowserWindow } from 'electron'
import { handle } from './router'
import { createLogger } from '../log'

const log = createLogger('FileWatcherService')

/**
 * 文件监听：chokidar 常驻，变更通过 push 事件推给渲染层。
 * 与 1.2.2 的 FileWatcherService 同职责，但路径集合自主管理。
 */

const watchers = new Map<string, FSWatcher>()

function broadcast(payload: { event: string; path: string; root: string }): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send(PUSH.fileWatcherEvents, payload)
  }
}

export function registerWatcherHandlers(): void {
  handle(CHANNEL.fsAddWatchPath, (_e, root: string) => {
    if (watchers.has(root)) return true
    const watcher = watch(root, {
      ignoreInitial: true,
      depth: 3,
      awaitWriteFinish: { stabilityThreshold: 400, pollInterval: 100 }
    })
    watcher.on('add', (path) => broadcast({ event: 'add', path, root }))
    watcher.on('unlink', (path) => broadcast({ event: 'unlink', path, root }))
    watcher.on('change', (path) => broadcast({ event: 'change', path, root }))
    watcher.on('error', (err) => log.warn('监听错误', { root, error: String(err) }))
    watchers.set(root, watcher)
    log.info('已监听目录', { root })
    return true
  })

  handle(CHANNEL.fsRemoveWatchPath, async (_e, root: string) => {
    const watcher = watchers.get(root)
    if (!watcher) return false
    await watcher.close()
    watchers.delete(root)
    return true
  })

  handle(CHANNEL.fsWatchPaths, async (_e, roots: string[]) => {
    for (const root of roots) {
      if (watchers.has(root)) continue
      const watcher = watch(root, {
        ignoreInitial: true,
        depth: 3,
        awaitWriteFinish: { stabilityThreshold: 400, pollInterval: 100 }
      })
      watcher.on('add', (path) => broadcast({ event: 'add', path, root }))
      watcher.on('unlink', (path) => broadcast({ event: 'unlink', path, root }))
      watcher.on('change', (path) => broadcast({ event: 'change', path, root }))
      watchers.set(root, watcher)
    }
    return [...watchers.keys()]
  })

  log.info('watch 通道已注册')
}

export async function closeAllWatchers(): Promise<void> {
  await Promise.all([...watchers.values()].map((w) => w.close()))
  watchers.clear()
}
