import { contextBridge, ipcRenderer } from 'electron'
import {
  CHANNEL,
  PUSH,
  type BrowserBatchProgress,
  type BrowserCountdownTick,
  type BrowserDownloadRequest,
  type ChannelName,
  type ClassifyApplyRequest,
  type ClassifyApplyResult,
  type TransferBatchResult,
  type TransferProgress,
  type TrashBatchResult,
  type FileWatcherEvent,
  type DependencySession,
  type DepParseResult,
  type DemandSyncRequest,
  type DemandSyncResult,
  type DirDetailEntry,
  type DownloadBatchResult,
  type DownloadIndexFailure,
  type DownloadRetryInfo,
  type GameLaunchRequest,
  type LlmCallRequest,
  type LlmCallResult,
  type PrefKind,
  type ClothingInsights,
  type ClothingScanCandidate,
  type ClothingScanProgress,
  type ClothingScanRequest,
  type ClothingScanResult,
  type UnindexedClothingVar,
  type ClothingVariantPageRequest,
  type ClothingVariantPageResult,
  type ClothingLooseResult,
  type HubPackageInfo,
  type MorphItem,
  type MorphFingerprintScan,
  type MorphSummary,
  type SceneClothingRef,
  type ThumbnailResult,
  type VarDiffBatchItem,
  type VarDiffResult,
  type VarImageEntry,
  type VarPackageInfo
} from '@vamtidy/contracts'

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
    runBootstrap: (lineId?: string) => invoke(CHANNEL.bootstrapRun, lineId),
    authorizedRoutes: () => invoke(CHANNEL.bootstrapGetAuthorizedRouteIds),
    netLines: () =>
      invoke<{ id: string; label: string; url: string; available: boolean }[]>(CHANNEL.netlineList),
    setNetLine: (lineId: string) => invoke(CHANNEL.netlineSet, lineId),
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
    get: (key: string) => invoke<unknown>(CHANNEL.storeGet, key),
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
  classify: {
    apply: (request: ClassifyApplyRequest) =>
      invoke<ClassifyApplyResult>(CHANNEL.classifyApply, request)
  },
  fs: {
    readDir: (dir: string) => invoke<DirDetailEntry[]>(CHANNEL.fsReadDirDetail, dir),
    getAllFiles: (dir: string, extensions: string[]) =>
      invoke<string[]>(CHANNEL.fsGetAllFiles, dir, extensions),
    exists: (path: string) => invoke(CHANNEL.fsCheckPathExist, path),
    existsMany: (paths: string[]) => invoke<boolean[]>(CHANNEL.fsCheckFilesExist, paths),
    /** 读 UTF-8 文本（备份导入等）；主进程限 8 MB。 */
    readTextFile: (path: string) => invoke<string>(CHANNEL.fsReadTextFile, path),
    filesize: (path: string) => invoke(CHANNEL.fsGetFilesize, path),
    fileHash: (path: string, algorithm?: string) => invoke(CHANNEL.fsGetFileHash, path, algorithm),
    folderSize: (dir: string) => invoke(CHANNEL.fsGetFolderSize, dir),
    mtime: (path: string) => invoke(CHANNEL.fsGetFileMtime, path),
    deleteFile: (path: string) => invoke<boolean>(CHANNEL.fsDeleteFile, path),
    deleteFiles: (paths: string[]) => invoke<boolean>(CHANNEL.fsDeleteFiles, paths),
    copyFiles: (items: { from: string; to: string }[]) => invoke(CHANNEL.fsCopyFiles, items),
    /** 导出：主进程弹目录选择器，目标允许在库根外；源仍受库根守卫。 */
    exportFiles: (items: { from: string; name: string }[], overwrite = true, folder?: string) =>
      invoke<TransferBatchResult>(CHANNEL.fsCopyFilesDialog, items, overwrite, folder),
    /** 移动到用户选定的目录（库外允许，语义同 `exportFiles`）。 */
    moveFilesToFolder: (
      items: { from: string; name: string }[],
      overwrite = true,
      folder?: string
    ) => invoke<TransferBatchResult>(CHANNEL.fsMoveFilesDialog, items, overwrite, folder),
    /** 中断正在跑的复制批次；无活跃批次时返回 `{ aborted: false }`。 */
    copyFilesAbort: () => invoke(CHANNEL.fsCopyFilesAbort),
    moveFiles: (items: { from: string; to: string }[]) =>
      invoke<TransferBatchResult>(CHANNEL.fsMoveFiles, items),
    /** 中断正在跑的移动批次；无活跃批次时返回 `{ aborted: false }`。 */
    moveFilesAbort: () => invoke(CHANNEL.fsMoveFilesAbort),
    /** 搬运/分类执行进度；返回取消订阅函数。 */
    onTransferProgress: (cb: (progress: TransferProgress) => void) =>
      subscribe<TransferProgress>(PUSH.copyFilesProgress, cb),
    /** 重置监听集合（原版 FileWatcherService.reset 语义）；返回实际监听的目录。 */
    watchPaths: (roots: string[]) => invoke<string[]>(CHANNEL.fsWatchPaths, roots),
    addWatchPath: (root: string) => invoke<boolean>(CHANNEL.fsAddWatchPath, root),
    removeWatchPath: (root: string) => invoke<boolean>(CHANNEL.fsRemoveWatchPath, root),
    /** 库根 `.var` 变更（1 秒节流成批）；返回取消订阅函数。 */
    onWatcherEvents: (cb: (events: FileWatcherEvent[]) => void) =>
      subscribe<FileWatcherEvent[]>(PUSH.fileWatcherEvents, cb),
    deleteFilesDetailed: (paths: string[]) =>
      invoke<TrashBatchResult>(CHANNEL.fsDeleteFilesDetailed, paths),
    createSymlink: (link: string, target: string) => invoke(CHANNEL.fsCreateSymlink, link, target),
    createFolderSymlink: (link: string, target: string) =>
      invoke(CHANNEL.fsCreateFolderSymlink, link, target)
  },
  /** 按需启动本地同步（1.2.2 `create-symlink` / `create-folder-symlink`）。 */
  demand: {
    syncLinks: (request: DemandSyncRequest) =>
      invoke<DemandSyncResult>(CHANNEL.demandSyncLinks, request),
    clearLinks: (gameRoot: string) => invoke<DemandSyncResult>(CHANNEL.demandClearLinks, gameRoot)
  },
  path: {
    dirname: (p: string) => invoke<string>(CHANNEL.pathGetDirname, p),
    basename: (p: string) => invoke<string>(CHANNEL.pathGetBasename, p),
    join: (...parts: string[]) => invoke<string>(CHANNEL.pathJoin, ...parts),
    selectFile: (filters?: unknown) => invoke<string | null>(CHANNEL.pathSelectFile, filters),
    /** 另存为文本；用户取消返回 `null`。 */
    saveTextFile: (defaultName: string, content: string) =>
      invoke<string | null>(CHANNEL.pathSaveTextFile, defaultName, content),
    selectFolder: () => invoke<string | null>(CHANNEL.pathSelectFolder),
    selectFolders: () => invoke<string[]>(CHANNEL.pathSelectFolders),
    /** 打开目录；目录不存在/无法打开时返回 `false`（原版同一语义）。 */
    openFolder: (p: string) => invoke<boolean>(CHANNEL.pathOpenFolder, p),
    openFile: (p: string) => invoke(CHANNEL.pathOpenFile, p),
    openFileLocation: (p: string) => invoke(CHANNEL.pathOpenFileLocation, p)
  },
  var: {
    /** 坏包返回 null（不是抛错），调用方必须处理 null。 */
    parse: (filePath: string) => invoke<VarPackageInfo | null>(CHANNEL.varParse, filePath),
    content: (filePath: string) => invoke(CHANNEL.varGetContent, filePath),
    /** 读包内文本条目（上限 1 MB）。`truncated` 为真时只返回前 1 MB。 */
    readText: (filePath: string, entryName: string, maxBytes?: number) =>
      invoke<{ text: string; truncated: boolean; byteLength: number }>(
        CHANNEL.varReadText,
        filePath,
        entryName,
        maxBytes
      ),
    thumbnail: (filePath: string) =>
      invoke<ThumbnailResult | null>(CHANNEL.varGetThumbnail, filePath),
    allImages: (filePath: string) => invoke<VarImageEntry[]>(CHANNEL.varGetAllImages, filePath),
    /** 列出库根下含人物变形的 VAR（A6）；只读中央目录条目名 */
    listMorphPackages: (root: string) =>
      invoke<{ varPath: string; fileName: string }[]>(CHANNEL.varListMorphPackages, root),
    /** `.vmb` 指纹（key/crc/size）；只读中央目录 */
    scanMorphFingerprints: (filePath: string) =>
      invoke<MorphFingerprintScan>(CHANNEL.varScanMorphFingerprints, filePath),
    /** 读取 `.vmb` 单条目并返回 SHA-1；缺失/坏包返回 null */
    hashMorphVmb: (filePath: string, key: string) =>
      invoke<string | null>(CHANNEL.varHashMorphVmb, filePath, key)
  },
  preset: {
    birthtime: (p: string) => invoke(CHANNEL.presetGetBirthtime, p),
    modifiedtime: (p: string) => invoke(CHANNEL.presetGetModifiedtime, p),
    thumbnail: (p: string) => invoke(CHANNEL.presetGetThumbnail, p),
    /** 同名 `.jpg` 转 JPEG data URL；没有缩略图返回 null。 */
    thumbnailBase64: (p: string) => invoke<string | null>(CHANNEL.presetGetThumbnailBase64, p),
    /** 删除预设与同名缩略图到回收站（过库根守卫）；全部成功才 `true`。 */
    delete: (filePaths: string | string[]) => invoke<boolean>(CHANNEL.presetDelete, filePaths),
    /** 复制预设到目录，连同同名缩略图。 */
    copy: (filePaths: string | string[], targetDir: string) =>
      invoke<{ copied: number; failed: number }>(CHANNEL.presetCopy, filePaths, targetDir),
    /**
     * 把依赖 VAR 复制到 `<targetDir>/presets-export/dependencies/`
     * （原版 `preset:copy-presets-packages`：全部成功 `true`，任一失败 `false`）。
     */
    copyPackages: (filePaths: string | string[], targetDir: string) =>
      invoke<boolean>(CHANNEL.presetCopyPackages, filePaths, targetDir),
    /** 弹出目录选择框，返回选中路径；取消返回 null。 */
    copyWithDialog: () => invoke<string | null>(CHANNEL.presetCopyWithDialog)
  },
  pref: {
    allList: (prefsDir: string) => invoke(CHANNEL.prefGetAllList, prefsDir),
    varPrefs: (prefsDir: string, varFileName: string) =>
      invoke(CHANNEL.prefGetVarPrefs, prefsDir, varFileName),
    /** 设置单个引用（`.fav`/`.hide` 为标记文件；`.prefs` 保留已有 JSON）。 */
    set: (prefsDir: string, varFileName: string, kind: PrefKind, on: boolean) =>
      invoke<boolean>(CHANNEL.prefSet, prefsDir, varFileName, kind, on),
    setList: (prefsDir: string, varFileNames: string[], kind: PrefKind, on: boolean) =>
      invoke<number>(CHANNEL.prefSetList, prefsDir, varFileNames, kind, on),
    remove: (prefsDir: string, varFileName: string, kind: PrefKind) =>
      invoke<boolean>(CHANNEL.prefRemove, prefsDir, varFileName, kind),
    removeList: (prefsDir: string, varFileNames: string[], kind: PrefKind) =>
      invoke<number>(CHANNEL.prefRemoveList, prefsDir, varFileNames, kind),
    clearEmpty: (prefsDir: string) => invoke<number>(CHANNEL.prefClearEmpty, prefsDir),
    clearEmptyAll: (prefsDirs: string[]) => invoke<number>(CHANNEL.prefClearEmptyAll, prefsDirs),
    removeVarPrefAll: (prefsDir: string, varFileName: string) =>
      invoke<boolean>(CHANNEL.prefRemoveVarPrefAll, prefsDir, varFileName),
    /** 按绝对路径删引用文件并清理空父目录；返回删除条数。 */
    removeAbsolutePaths: (filePaths: string[]) =>
      invoke<number>(CHANNEL.prefRemoveAbsolutePaths, filePaths),
    removeAbsolutePath: (filePath: string) =>
      invoke<boolean>(CHANNEL.prefRemoveAbsolutePath, filePath),
    /** 由 `.fav`/`.hide` 路径反推包内缩略图；`varPath` 可显式指定包。 */
    thumbnail: (prefPath: string, varPath?: string) =>
      invoke<ThumbnailResult | null>(CHANNEL.prefGetThumbnail, prefPath, varPath),
    openDir: (prefsDir: string) => invoke(CHANNEL.prefOpenDir, prefsDir)
  },
  clothing: {
    parse: (varPath: string, gameRoot: string) => invoke(CHANNEL.clothingParse, varPath, gameRoot),
    /** 候选来自 VAR 索引，主进程只比对 size+mtime，不遍历磁盘。 */
    prepareIndex: (candidates: ClothingScanCandidate[]) =>
      invoke<UnindexedClothingVar[]>(CHANNEL.clothingPrepareIndex, candidates),
    /** 批量扫描：主进程内限并发，整批只写一次索引。 */
    scanBatch: (request: ClothingScanRequest) =>
      invoke<ClothingScanResult>(CHANNEL.clothingScanBatch, request),
    /** 服饰批量扫描进度；返回取消订阅函数。 */
    onScanProgress: (cb: (progress: ClothingScanProgress) => void) =>
      subscribe<ClothingScanProgress>(PUSH.clothingScanProgress, cb),
    getCache: () => invoke(CHANNEL.clothingGetCache),
    setCache: (value: unknown) => invoke(CHANNEL.clothingSetCache, value),
    clearCache: () => invoke(CHANNEL.clothingClearCache),
    getCacheMeta: () => invoke(CHANNEL.clothingGetCacheMeta),
    getCachePage: (request: unknown) => invoke(CHANNEL.clothingGetCachePage, request),
    unloadCache: () => invoke(CHANNEL.clothingUnloadCache),
    updateCacheItem: (varPath: string, internalPath: string, tags: string[]) =>
      invoke(CHANNEL.clothingUpdateCacheItem, varPath, internalPath, tags),
    /** C-3…C-7：重复 uid / 使用率 / 材质替换 / 体积归因 / 预设引用图。 */
    getInsights: (root: string) => invoke<ClothingInsights>(CHANNEL.clothingGetInsights, root),
    getVariants: (request: ClothingVariantPageRequest) =>
      invoke<ClothingVariantPageResult>(CHANNEL.clothingGetVariants, request),
    saveUserTags: (
      gameRootPath: string,
      varPath: string,
      internalPath: string,
      tags: string[],
      replaceBuiltInTags = false
    ) =>
      invoke<boolean>(
        CHANNEL.clothingSaveUserTags,
        gameRootPath,
        varPath,
        internalPath,
        tags,
        replaceBuiltInTags
      ),
    getThumbnail: (varPath: string, entryPath: string) =>
      invoke(CHANNEL.clothingGetThumbnail, varPath, entryPath),
    getThumbnailBatch: (requests: { varPath: string; entryPath: string }[]) =>
      invoke(CHANNEL.clothingGetThumbnailBatch, requests),
    /** 游戏目录下散装 `.vam`（不在 VAR 里），与 VAR 索引分开返回 */
    parseCustom: (gameRoot: string) =>
      invoke<ClothingLooseResult>(CHANNEL.clothingParseCustom, gameRoot),
    /** 扫场景 / 服饰预设 JSON，抽出全部服饰引用（去重，按 internalId） */
    scanForeignScene: (files: string | string[]) =>
      invoke<SceneClothingRef[]>(CHANNEL.clothingScanForeignScene, files),
    /** 与库内身份对撞，分 存在 / 缺失 / 场景内已关闭 三组 */
    matchForeignScene: (refs: SceneClothingRef[]) =>
      invoke<{
        matched: SceneClothingRef[]
        missing: SceneClothingRef[]
        disabled: SceneClothingRef[]
      }>(CHANNEL.clothingMatchForeignScene, refs)
  },
  // 胶囊通道组中的预设依赖解析：保留既有 IPC 契约，仅由本地解析服务实现。
  capsule: {
    presetDepsBegin: (paths: string[]) =>
      invoke<DependencySession>(CHANNEL.capsulePresetDepsBegin, paths),
    presetDepsGet: (sessionId: string, filePath: string) =>
      invoke<DepParseResult>(CHANNEL.capsulePresetDepsGet, sessionId, filePath),
    presetDepsEnd: (sessionId: string) =>
      invoke<{ released: boolean }>(CHANNEL.capsulePresetDepsEnd, sessionId),
    varDiffEntries: (pathA: string, pathB: string) =>
      invoke<VarDiffResult>(CHANNEL.capsuleVarDiffEntries, pathA, pathB),
    varDiffEntriesBatch: (pairs: [string, string][], sessionId?: string) =>
      invoke<VarDiffBatchItem[]>(CHANNEL.capsuleVarDiffEntriesBatch, pairs, sessionId),
    /** 取消进行中的批量差异；找不到 session 返回 false。 */
    cancelVarDiffBatch: (sessionId: string) =>
      invoke<boolean>(CHANNEL.capsuleVarDiffEntriesBatchCancel, sessionId),
    /**
     * 自动选择：返回每组**要保留**的那一份（不返回待删列表）。
     * `pathSortRank` 由主进程统一重算，调用方不必给。
     */
    /** 变形分析会话（A6）：只接受本次 `begin` 声明过的路径 */
    morphBegin: (paths: string[]) =>
      invoke<{ sessionId: string }>(CHANNEL.capsuleMorphBegin, paths),
    morphAnalyze: (sessionId: string, varPath: string) =>
      invoke<MorphSummary>(CHANNEL.capsuleMorphAnalyze, sessionId, varPath),
    morphList: (sessionId: string, varPath: string) =>
      invoke<MorphItem[]>(CHANNEL.capsuleMorphList, sessionId, varPath),
    morphEnd: (sessionId: string) => invoke<boolean>(CHANNEL.capsuleMorphEnd, sessionId),
    autoSelect: (input: {
      groups: {
        type: string
        candidates: {
          path: string
          size: number
          saveMatched: boolean
          deletePriority: number
          pathSortRank?: number
        }[]
      }[]
      sizePreference?: 'none' | 'largest' | 'smallest'
      includeConflict?: boolean
    }) => invoke<string[]>(CHANNEL.capsuleAutoSelect, input)
  },
  /** LLM：端点由用户自填，不内置任何厂商。 */
  image: {
    /** 小于阈值直返原图；超过阈值缩到 256px 长边 + WebP q72。 */
    compressThumbnail: (filePath: string, maxBytes?: number) =>
      invoke<ThumbnailResult>(CHANNEL.imageCompressThumbnail, filePath, maxBytes)
  },
  llm: {
    testConnection: (baseUrl: string) =>
      invoke<{ ok: boolean; endpoint: string; host: string; method: string }>(
        CHANNEL.llmTestConnection,
        baseUrl
      ),
    testConnectionStream: (baseUrl: string) =>
      invoke<{ ok: boolean; endpoint: string; host: string; streaming: boolean }>(
        CHANNEL.llmTestConnectionStream,
        baseUrl
      ),
    callApi: (request: LlmCallRequest) => invoke<LlmCallResult>(CHANNEL.llmCallApi, request),
    callApiStream: (request: LlmCallRequest) =>
      invoke<LlmCallResult & { chunks: number }>(CHANNEL.llmCallApiStream, request)
  },
  settings: {
    setPreciseDependenciesMode: (mode: 'off' | 'full' | 'fallback') =>
      invoke(CHANNEL.settingsSetPreciseDependenciesMode, mode)
  },
  download: {
    /** Hub 包信息；网络失败返回 null（原版行为），查不到的包是 `"null"` 占位。 */
    info: (packageNames: string[]) =>
      invoke<HubPackageInfo[] | null>(CHANNEL.downloadGetInfo, packageNames),
    /** 外部浏览器批量打开（原版 browserDownloadStart）。 */
    start: (request: BrowserDownloadRequest) =>
      invoke<{ started: number; total: number }>(CHANNEL.downloadStart, request),
    pause: () => invoke<boolean>(CHANNEL.downloadPause),
    resume: () => invoke<boolean>(CHANNEL.downloadResume),
    stop: () => invoke<boolean>(CHANNEL.downloadStop),
    skip: () => invoke<boolean>(CHANNEL.downloadSkip),
    cancel: () => invoke<boolean>(CHANNEL.downloadCancel),
    /** 进程内 HTTP 队列；完成时返回汇总，过程中全部走推送。 */
    varFiles: (urlList: string[], outputDir: string, filenames?: string[]) =>
      invoke<DownloadBatchResult>(CHANNEL.downloadVarFiles, urlList, outputDir, filenames),
    onBatchDownloaded: (cb: (p: BrowserBatchProgress) => void) =>
      subscribe(PUSH.downloadBatchDone, cb),
    onCountdownTick: (cb: (p: BrowserCountdownTick) => void) =>
      subscribe(PUSH.downloadCountdownTick, cb),
    onBrowserComplete: (cb: () => void) => subscribe(PUSH.downloadComplete, cb),
    onProgress: (cb: (percent: number) => void) => subscribe(PUSH.downloadPercent, cb),
    onEta: (cb: (seconds: number) => void) => subscribe(PUSH.downloadEta, cb),
    onSpeed: (cb: (kbps: number) => void) => subscribe(PUSH.downloadSpeed, cb),
    onFilename: (cb: (filename: string) => void) => subscribe(PUSH.downloadFilename, cb),
    onMessage: (cb: (message: string) => void) => subscribe(PUSH.downloadMessage, cb),
    onProgressIndex: (cb: (done: number) => void) => subscribe(PUSH.downloadProgressIndex, cb),
    onIndexSuccess: (cb: (index: number) => void) => subscribe(PUSH.downloadIndexSuccess, cb),
    onIndexFailed: (cb: (failure: DownloadIndexFailure) => void) =>
      subscribe(PUSH.downloadIndexFailed, cb),
    onRetrying: (cb: (info: DownloadRetryInfo) => void) => subscribe(PUSH.downloadRetrying, cb),
    onFinished: (cb: () => void) => subscribe(PUSH.downloadFinished, cb),
    onSkipped: (cb: (filename: string) => void) => subscribe(PUSH.downloadSkipped, cb)
  },
  system: {
    openUrl: (url: string) => invoke(CHANNEL.systemOpenUrl, url),
    /** `null` = 探测失败（无法判断），UI 应显示「未知」而非「未启用」。 */
    checkAdmin: () => invoke<boolean | null>(CHANNEL.systemCheckAdmin),
    /** 驱动是否 NTFS（软链/硬链可行性）；非 NTFS 或探测失败返回 false */
    checkNtfs: (path: string) => invoke(CHANNEL.systemCheckNtfs, path),
    isDarkMode: () => invoke<boolean>(CHANNEL.systemIsDarkMode)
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
