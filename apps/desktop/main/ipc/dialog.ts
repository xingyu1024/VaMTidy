import { dialog, shell } from 'electron'
import { CHANNEL } from '@vamtidy/contracts'
import { handle } from './router'
import { createLogger } from '../log'

const log = createLogger('CommonHandler')

/**
 * 对话框、路径选择器、外部程序。
 * 这些通道需要 BrowserWindow 句柄，由 window 模块在窗口创建后注入。
 */
let getFocusedWindow: (() => Electron.BrowserWindow | null) | null = null

export function setDialogWindowProvider(provider: () => Electron.BrowserWindow | null): void {
  getFocusedWindow = provider
}

function windowOrNull(): Electron.BrowserWindow | null {
  return getFocusedWindow?.() ?? null
}

export function registerDialogHandlers(): void {
  handle(CHANNEL.dialogOpenFile, async (_e, options: Electron.OpenDialogOptions = {}) => {
    const win = windowOrNull()
    const result = win
      ? await dialog.showOpenDialog(win, { properties: ['openFile'], ...options })
      : await dialog.showOpenDialog({ properties: ['openFile'], ...options })
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })

  handle(CHANNEL.pathSelectFile, async (_e, filters?: Electron.FileFilter[]) => {
    const win = windowOrNull()
    const options: Electron.OpenDialogOptions = { properties: ['openFile'] }
    if (filters) options.filters = filters
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })

  handle(CHANNEL.pathSelectFolder, async (_e) => {
    const win = windowOrNull()
    const options: Electron.OpenDialogOptions = { properties: ['openDirectory'] }
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })

  handle(CHANNEL.pathSelectFolders, async (_e) => {
    const win = windowOrNull()
    const options: Electron.OpenDialogOptions = { properties: ['openDirectory', 'multiSelections'] }
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    return result.canceled ? [] : result.filePaths
  })

  /**
   * 另存为。
   *
   * 这是路径守卫的**唯一刻意例外**：目标路径由用户在系统保存对话框里
   * 亲自选定（通常导出到桌面/文档），不能强行限制在 VaM 库根内。
   * 其余写操作（复制/移动/删除/软链）一律过 `assertInsideAny`。
   */
  handle(CHANNEL.pathSaveTextFile, async (_e, defaultName: string, content: string) => {
    const win = windowOrNull()
    const options: Electron.SaveDialogOptions = { defaultPath: defaultName }
    const result = win
      ? await dialog.showSaveDialog(win, options)
      : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return null
    const { writeFile } = await import('node:fs/promises')
    await writeFile(result.filePath, content, 'utf8')
    return result.filePath
  })

  log.info('dialog 通道已注册')
}

export async function openExternal(url: string): Promise<void> {
  await shell.openExternal(url)
}
