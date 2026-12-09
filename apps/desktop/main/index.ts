import { app, BrowserWindow } from 'electron'
import { join } from 'node:path'
import { electronApp, is, optimizer } from '@electron-toolkit/utils'
import { configureLogging, createLogger } from './log'
import { registerAllIpc } from './ipc'
import { setDialogWindowProvider } from './ipc/dialog'
import { closeAllWatchers } from './ipc/watcher'
import { createMainWindow, getMainWindow } from './window'
import { closeVamIndex, configureVamIndex } from './services/vam-index'
import { configureClothingIndex } from './services/clothing'

const log = createLogger('MainWindow')

/**
 * 单实例锁：`userData` 下的 IndexedDB 与 electron-store 都不支持多进程并发写。
 * 第二个实例直接退出，并把已存在的窗口带到前台。
 *
 * 注意 E2E：每个用例用独立 `--user-data-dir`，锁按 userData 区分，不互相干扰。
 */
const gotSingleInstanceLock = app.requestSingleInstanceLock()

if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const existing = getMainWindow()
    if (!existing) return
    if (existing.isMinimized()) existing.restore()
    existing.show()
    existing.focus()
  })
}

const isPrerelease = (): boolean => app.getVersion().includes('-')

/**
 * 窗口图标路径。
 *
 * 打包后 `build/` 不在 asar 内（`electron-builder.yml` 的 `files` 只收 `out/**`），
 * 由 `extraResources` 落到 `<resources>/resources/icon.ico`。此前恒用
 * `__dirname/../../build/icon.ico`，安装版取不到文件，窗口回落到默认 Electron 图标。
 */
function resolveIconPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'resources', 'icon.ico')
    : join(__dirname, '../../build/icon.ico')
}

function createWindow(): void {
  createMainWindow({
    version: app.getVersion(),
    isPrerelease: isPrerelease(),
    preloadPath: join(__dirname, '../preload/index.js'),
    iconPath: resolveIconPath(),
    ...(is.dev && process.env['ELECTRON_RENDERER_URL']
      ? { devUrl: process.env['ELECTRON_RENDERER_URL'] }
      : {}),
    rendererHtml: join(__dirname, '../renderer/index.html')
  })
}

app.whenReady().then(() => {
  configureLogging(is.dev)
  electronApp.setAppUserModelId('com.vamtidy.app')

  app.on('browser-window-created', (_event, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  setDialogWindowProvider(() => BrowserWindow.getFocusedWindow() ?? getMainWindow())
  configureVamIndex(app.getPath('userData'))
  configureClothingIndex(app.getPath('userData'))

  registerAllIpc({ verbose: is.dev })
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

/**
 * 退出清理。
 *
 * 回归：原实现是 `void closeVamIndex()` —— 既不 await，也不关文件监听。
 * ZipPool 的 idle 定时器与 chokidar 的 FSWatcher 都让事件循环保持存活，
 * 于是 `app.quit()` 之后进程要拖到定时器到期才退出（E2E 里 `app.close()`
 * 实测卡 20~60 秒，Playwright 判 worker teardown 超时）。
 *
 * 做法：`will-quit` 里同步关掉所有会挂住事件循环的资源，不做异步等待。
 * - ZipPool.closeAll 的句柄关闭用 `.close()` 但不等；
 * - chokidar 的 watcher 用 `close()`（其内部 promise 已 unref 过不阻塞）。
 * 清理是「尽力而为」：任一资源关闭失败都不阻止退出。
 */
function releaseResources(): void {
  try {
    void closeVamIndex().catch((error) => log.warn('关闭 ZIP 池失败', error))
  } catch (error) {
    log.warn('关闭 ZIP 池异常', error)
  }
  try {
    void closeAllWatchers().catch((error) => log.warn('关闭文件监听失败', error))
  } catch (error) {
    log.warn('关闭文件监听异常', error)
  }
}

app.on('will-quit', () => {
  releaseResources()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

process.on('uncaughtException', (err) => {
  log.error('未捕获异常', err)
})

process.on('unhandledRejection', (reason) => {
  log.error('未处理的 Promise 拒绝', reason)
})
