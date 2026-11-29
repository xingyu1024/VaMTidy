import { contextBridge, ipcRenderer } from 'electron'
import { CHANNEL, PUSH, type ChannelName, type GameLaunchRequest } from '@vamtidy/contracts'

/**
 * preload — 唯一的桥。零业务逻辑，只做白名单转发。
 *
 * 与 1.2.2 的刻意差异（D-01）：原版把整个 `ipcRenderer` 与 100+ 通道
 * 直接透传给渲染层，渲染层可以 invoke 任意通道。本仓改为按契约生成方法，
 * 未声明的通道无法调用，参数形状由 contracts 类型约束。
 *
 * **不暴露 `electronAPI`**：`@electron-toolkit/preload` 的 `electronAPI` 含
 * 完整 `ipcRenderer`（可 invoke 任意通道名）与 `process.env`（全部环境变量），
 * 一旦暴露，上面的白名单约束会被一条 `window.electron.ipcRenderer.invoke()`
 * 完全绕过。渲染层需要的应用元信息走 `api.app.versions()`。
 */

const invoke = <T>(channel: ChannelName, ...args: unknown[]): Promise<T> =>
  ipcRenderer.invoke(channel, ...args) as Promise<T>

/** 订阅推送事件，返回取消订阅函数（与原版习惯一致）。 */
const subscribe = <T>(channel: string, cb: (payload: T) => void): (() => void) => {
  const listener = (_event: unknown, payload: T): void => cb(payload)
  ipcRenderer.on(channel, listener as never)
  return () => ipcRenderer.removeListener(channel, listener as never)
}

const api = {
  access: {
    membershipStatus: () => invoke(CHANNEL.membershipGetStatus),
    sessionState: () => invoke(CHANNEL.sessionGetState),
    bootstrapPolicy: () => invoke(CHANNEL.bootstrapGetPolicy),
    authorizedRoutes: () => invoke(CHANNEL.bootstrapGetAuthorizedRouteIds),
    presetGate: () => invoke(CHANNEL.gatePresetGet),
    statisticsGate: () => invoke(CHANNEL.gateStatisticsGet),
    clothingGate: () => invoke(CHANNEL.gateClothingGet)
  },
  app: {
    versions: () => invoke(CHANNEL.appGetVersion),
    checkNewVersion: () => invoke(CHANNEL.appCheckNewVersion),
    announcementList: () => invoke(CHANNEL.appGetAnnouncementList),
    carouselList: () => invoke(CHANNEL.appGetCarouselList),
    quit: () => invoke(CHANNEL.appQuit),
    openLogsFolder: () => invoke(CHANNEL.appOpenLogsFolder)
  },
  store: {
    get: (key: string) => invoke(CHANNEL.storeGet, key),
    set: (key: string, value: unknown) => invoke(CHANNEL.storeSet, key, value),
    delete: (key: string) => invoke(CHANNEL.storeDelete, key),
    keys: () => invoke(CHANNEL.storeKeys)
  },
  backup: {
    commonFolderSave: () => invoke(CHANNEL.backupCommonFolderSave),
    commonFolderOpen: () => invoke(CHANNEL.backupCommonFolderOpen)
  },
  game: {
    launch: (request: GameLaunchRequest) => invoke(CHANNEL.gameLaunch, request)
  },
  fs: {
    readDir: (dir: string) => invoke(CHANNEL.fsReadDirDetail, dir),
    getAllFiles: (dir: string, extensions: string[]) =>
      invoke(CHANNEL.fsGetAllFiles, dir, extensions),
    exists: (path: string) => invoke(CHANNEL.fsCheckPathExist, path),
    filesize: (path: string) => invoke(CHANNEL.fsGetFilesize, path),
    fileHash: (path: string, algorithm?: string) => invoke(CHANNEL.fsGetFileHash, path, algorithm),
    folderSize: (dir: string) => invoke(CHANNEL.fsGetFolderSize, dir),
    mtime: (path: string) => invoke(CHANNEL.fsGetFileMtime, path),
    deleteFile: (path: string) => invoke(CHANNEL.fsDeleteFile, path),
    deleteFiles: (paths: string[]) => invoke(CHANNEL.fsDeleteFiles, paths),
    copyFiles: (items: { from: string; to: string }[]) => invoke(CHANNEL.fsCopyFiles, items),
    /** 中断正在跑的复制批次；无活跃批次时返回 `{ aborted: false }`。 */
    copyFilesAbort: () => invoke(CHANNEL.fsCopyFilesAbort),
    moveFiles: (items: { from: string; to: string }[]) => invoke(CHANNEL.fsMoveFiles, items),
    /** 中断正在跑的移动批次；无活跃批次时返回 `{ aborted: false }`。 */
    moveFilesAbort: () => invoke(CHANNEL.fsMoveFilesAbort),
    deleteFilesDetailed: (paths: string[]) => invoke(CHANNEL.fsDeleteFilesDetailed, paths),
    createSymlink: (link: string, target: string) => invoke(CHANNEL.fsCreateSymlink, link, target),
    createFolderSymlink: (link: string, target: string) =>
      invoke(CHANNEL.fsCreateFolderSymlink, link, target)
  },
  path: {
    dirname: (p: string) => invoke(CHANNEL.pathGetDirname, p),
    basename: (p: string) => invoke(CHANNEL.pathGetBasename, p),
    join: (...parts: string[]) => invoke(CHANNEL.pathJoin, ...parts),
    selectFile: (filters?: unknown) => invoke(CHANNEL.pathSelectFile, filters),
    selectFolder: () => invoke(CHANNEL.pathSelectFolder),
    selectFolders: () => invoke(CHANNEL.pathSelectFolders),
    openFolder: (p: string) => invoke(CHANNEL.pathOpenFolder, p),
    openFile: (p: string) => invoke(CHANNEL.pathOpenFile, p),
    openFileLocation: (p: string) => invoke(CHANNEL.pathOpenFileLocation, p)
  },
  var: {
    parse: (filePath: string) => invoke(CHANNEL.varParse, filePath),
    content: (filePath: string) => invoke(CHANNEL.varGetContent, filePath),
    thumbnail: (filePath: string) => invoke(CHANNEL.varGetThumbnail, filePath),
    allImages: (filePath: string) => invoke(CHANNEL.varGetAllImages, filePath)
  },
  preset: {
    birthtime: (p: string) => invoke(CHANNEL.presetGetBirthtime, p),
    modifiedtime: (p: string) => invoke(CHANNEL.presetGetModifiedtime, p),
    thumbnail: (p: string) => invoke(CHANNEL.presetGetThumbnail, p)
  },
  pref: {
    allList: (prefsDir: string) => invoke(CHANNEL.prefGetAllList, prefsDir),
    varPrefs: (prefsDir: string, varFileName: string) =>
      invoke(CHANNEL.prefGetVarPrefs, prefsDir, varFileName),
    openDir: (prefsDir: string) => invoke(CHANNEL.prefOpenDir, prefsDir)
  },
  clothing: {
    parse: (varPath: string, gameRoot: string) => invoke(CHANNEL.clothingParse, varPath, gameRoot),
    prepareIndex: (gameRoot: string) => invoke(CHANNEL.clothingPrepareIndex, gameRoot),
    getCache: () => invoke(CHANNEL.clothingGetCache),
    setCache: (value: unknown) => invoke(CHANNEL.clothingSetCache, value),
    clearCache: () => invoke(CHANNEL.clothingClearCache),
    getCacheMeta: () => invoke(CHANNEL.clothingGetCacheMeta),
    getCachePage: (request: unknown) => invoke(CHANNEL.clothingGetCachePage, request),
    unloadCache: () => invoke(CHANNEL.clothingUnloadCache),
    updateCacheItem: (varPath: string, internalPath: string, tags: string[]) =>
      invoke(CHANNEL.clothingUpdateCacheItem, varPath, internalPath, tags),
    saveUserTags: (varPath: string, internalPath: string, tags: string[]) =>
      invoke(CHANNEL.clothingSaveUserTags, varPath, internalPath, tags),
    getThumbnail: (varPath: string, entryPath: string) =>
      invoke(CHANNEL.clothingGetThumbnail, varPath, entryPath),
    getThumbnailBatch: (requests: { varPath: string; entryPath: string }[]) =>
      invoke(CHANNEL.clothingGetThumbnailBatch, requests)
  },
  // 胶囊通道组中的预设依赖解析：保留既有 IPC 契约，仅由本地解析服务实现。
  capsule: {
    presetDepsBegin: (paths: string[]) => invoke(CHANNEL.capsulePresetDepsBegin, paths),
    presetDepsGet: (sessionId: string, filePath: string) =>
      invoke(CHANNEL.capsulePresetDepsGet, sessionId, filePath),
    presetDepsEnd: (sessionId: string) => invoke(CHANNEL.capsulePresetDepsEnd, sessionId),
    varDiffEntries: (pathA: string, pathB: string) =>
      invoke(CHANNEL.capsuleVarDiffEntries, pathA, pathB),
    varDiffEntriesBatch: (pairs: [string, string][]) =>
      invoke(CHANNEL.capsuleVarDiffEntriesBatch, pairs)
  },
  settings: {
    setPreciseDependenciesMode: (mode: 'off' | 'full' | 'fallback') =>
      invoke(CHANNEL.settingsSetPreciseDependenciesMode, mode)
  },
  download: {
    info: () => invoke(CHANNEL.downloadGetInfo),
    start: (request: unknown) => invoke(CHANNEL.downloadStart, request),
    pause: () => invoke(CHANNEL.downloadPause),
    resume: () => invoke(CHANNEL.downloadResume),
    stop: () => invoke(CHANNEL.downloadStop),
    cancel: () => invoke(CHANNEL.downloadCancel),
    onProgress: (cb: (p: unknown) => void) => subscribe(PUSH.downloadPercent, cb),
    onFinished: (cb: () => void) => subscribe(PUSH.downloadFinished, cb),
    onSkipped: (cb: (name: string) => void) => subscribe(PUSH.downloadSkipped, cb)
  },
  system: {
    openUrl: (url: string) => invoke(CHANNEL.systemOpenUrl, url),
    checkAdmin: () => invoke(CHANNEL.systemCheckAdmin),
    isDarkMode: () => invoke(CHANNEL.systemIsDarkMode)
  },
  send: {
    /** 极少数需要 renderer → main 单向通知的场景（如日志） */
    log: (...args: unknown[]) => invoke(CHANNEL.systemConsoleLog, ...args)
  }
} as const

export type RendererApi = typeof api

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // 退化路径：仅在 contextIsolation 关闭时使用（本项目恒开启）
  const w = window as unknown as Record<string, unknown>
  w.api = api
}
