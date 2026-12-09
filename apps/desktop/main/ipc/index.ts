import { registerAccessHandlers } from './access'
import { registerAccountHandlers } from './account'
import { registerAppHandlers } from './app'
import { registerClassifyHandlers } from './classify'
import { registerClothingHandlers } from './clothing'
import { registerDemandHandlers } from './demand'
import { registerDialogHandlers } from './dialog'
import { registerDownloadHandlers } from './download'
import { registerFsReadHandlers } from './fs'
import { registerFsWriteHandlers } from './fs-write'
import { registerImageHandlers } from './image'
import { registerLlmHandlers } from './llm'
import { registerMiscHandlers } from './misc'
import { registerPathHandlers } from './path'
import { registerPrefHandlers } from './pref'
import { registerPresetHandlers } from './preset'
import { registerSymlinkHandlers } from './symlink'
import { registerVarHandlers } from './var'
import { registerWatcherHandlers } from './watcher'
import { reportRegistrationGaps } from './router'
import { createLogger } from '../log'

const log = createLogger('IpcRouter')

export interface RegisterOptions {
  /** 是否在完成后打印未实现通道清单（开发模式） */
  verbose?: boolean
}

/**
 * 一次性注册全部 IPC。顺序无关，但重复通道会抛错——这是契约漂移的早警报。
 */
export function registerAllIpc(options: RegisterOptions = {}): void {
  registerAccessHandlers()
  registerAccountHandlers()
  registerAppHandlers()
  registerClassifyHandlers()
  registerClothingHandlers()
  registerDemandHandlers()
  registerDialogHandlers()
  registerDownloadHandlers()
  registerFsReadHandlers()
  registerFsWriteHandlers()
  registerImageHandlers()
  registerLlmHandlers()
  registerMiscHandlers()
  registerPathHandlers()
  registerPrefHandlers()
  registerPresetHandlers()
  registerSymlinkHandlers()
  registerVarHandlers()
  registerWatcherHandlers()

  const gaps = reportRegistrationGaps()
  if (options.verbose) {
    log.info(`IPC 注册完成；契约未覆盖 ${gaps.missing.length} 条`, gaps.missing)
  }
}
