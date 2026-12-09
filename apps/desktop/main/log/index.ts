import log from 'electron-log'

/**
 * 分模块 logger。1.2.2 用同名 logger 区分 16 个模块（MainWindow、DownloadHandler…），
 * 这里保留同样的切分粒度，便于对照排查。
 */
export type LogScope =
  | 'MainWindow'
  | 'AppService'
  | 'UserController'
  | 'DeviceController'
  | 'VersionController'
  | 'CommonHandler'
  | 'DownloadHandler'
  | 'SymlinkHandler'
  | 'FileWatcherService'
  | 'PresetHandler'
  | 'PresetPage'
  | 'StatisticsPage'
  | 'ClothingService'
  | 'ClothingCacheService'
  | 'ClothingIndexCapsule'
  | 'ClothingPage'
  | 'StoreHandler'
  | 'LlmHandler'
  | 'ClassifyHandler'
  | 'DemandHandler'
  | 'IpcRouter'

export function createLogger(scope: LogScope) {
  const scoped = log.scope(scope)
  return {
    info: (message: string, detail?: unknown) =>
      detail === undefined ? scoped.info(message) : scoped.info(message, detail),
    warn: (message: string, detail?: unknown) =>
      detail === undefined ? scoped.warn(message) : scoped.warn(message, detail),
    error: (message: string, detail?: unknown) =>
      detail === undefined ? scoped.error(message) : scoped.error(message, detail)
  }
}

/** 测试与开发环境下把日志级别调低，避免刷屏。 */
export function configureLogging(isDev: boolean): void {
  log.transports.file.level = isDev ? 'info' : 'warn'
  log.transports.console.level = isDev ? 'debug' : false
}

export function getLogFilePath(): string {
  return log.transports.file.getFile().path
}
