import { readFile, writeFile } from 'node:fs/promises'
import { dialog, shell } from 'electron'
import {
  AppError,
  CHANNEL,
  DEPENDENCY_SCAN_MODE,
  ERROR_CODE,
  STORE_KEY,
  type CommonFolderExportResult,
  type CommonFolderImportResult,
  type CommonFoldersByRoot,
  type DependencyScanMode,
  type GameLaunchRequest
} from '@vamtidy/contracts'
import { handle } from './router'
import { createLogger } from '../log'
import { getActiveGameRoot, getGameRoots, getStore, setPreciseDependenciesMode } from '../store'
import { launchGame } from '../services/start/launch'
import {
  mergeCommonFolders,
  parseCommonFolderBackup,
  serializeCommonFolders
} from '../services/start/common-folders'

const log = createLogger('AppService')

export function registerMiscHandlers(): void {
  handle(CHANNEL.backupDemandSave, () => false)
  handle(CHANNEL.backupDemandOpen, () => null)
  handle(CHANNEL.backupCollectionSave, () => false)
  handle(CHANNEL.backupCollectionOpen, () => null)

  handle(CHANNEL.backupCommonFolderSave, async (): Promise<CommonFolderExportResult> => {
    const root = getActiveGameRoot()
    if (!root) throw new AppError(ERROR_CODE.invalidArgument, '请先选择 VaM 库根目录')
    const allFolders = getStore().get(STORE_KEY.commonFolders)
    const result = await dialog.showSaveDialog({
      title: '导出常用文件夹',
      defaultPath: 'VaMTidy-常用文件夹.json',
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (result.canceled || !result.filePath) {
      throw new AppError(ERROR_CODE.aborted, '已取消导出')
    }
    await writeFile(result.filePath, serializeCommonFolders(allFolders[root] ?? []), 'utf8')
    return { exported: true, path: result.filePath }
  })

  handle(CHANNEL.backupCommonFolderOpen, async (): Promise<CommonFolderImportResult> => {
    const root = getActiveGameRoot()
    if (!root) throw new AppError(ERROR_CODE.invalidArgument, '请先选择 VaM 库根目录')
    const result = await dialog.showOpenDialog({
      title: '导入常用文件夹',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (result.canceled || !result.filePaths[0]) {
      throw new AppError(ERROR_CODE.aborted, '已取消导入')
    }
    const content = await readFile(result.filePaths[0], 'utf8')
    const incoming = parseCommonFolderBackup(content, root, getGameRoots())
    const allFolders = getStore().get(STORE_KEY.commonFolders)
    const folders = mergeCommonFolders(allFolders[root] ?? [], incoming)
    const next: CommonFoldersByRoot = { ...allFolders, [root]: folders }
    getStore().set(STORE_KEY.commonFolders, next)
    return { imported: incoming.length, total: folders.length }
  })

  handle(CHANNEL.discoverGetCreatorList, () => [])
  handle(CHANNEL.discoverGetPromotedCreatorList, () => [])
  handle(CHANNEL.discoverGetCreatorWorks, () => [])
  handle(CHANNEL.discoverSearchCreator, () => [])
  handle(CHANNEL.discoverCreateCreator, () => null)

  handle(CHANNEL.updateGetReleaseNotes, () => null)
  handle(CHANNEL.updateIsNewerVersion, () => false)

  handle(CHANNEL.settingsSetPreciseDependenciesMode, (_e, mode: unknown) => {
    if (
      typeof mode !== 'string' ||
      !DEPENDENCY_SCAN_MODE.includes(mode as DependencyScanMode)
    ) {
      throw new AppError(ERROR_CODE.invalidArgument, '依赖解析模式必须是 off、full 或 fallback')
    }
    setPreciseDependenciesMode(mode as DependencyScanMode)
    return true
  })

  handle(CHANNEL.gameLaunch, (_e, request: GameLaunchRequest) =>
    launchGame(request, getGameRoots(), getStore().get(STORE_KEY.launchPreferences), (path) =>
      shell.openPath(path)
    )
  )

  log.info('misc 通道已注册')
}
