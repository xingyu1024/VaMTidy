/**
 * IPC 通道名 — 全仓唯一事实源。
 *
 * 命名规则：`<domain>.<action>`，全部自主命名。原版 vambox 1.2.2 的通道标识
 * 短码只作为取证对象存在于 `evidence/static/ipc-channels.json`（构建产物外），
 * 不进入本仓源码，见 docs/parity/deviations.md D-01。
 *
 * 规模基线（1.2.2 实测）：182 个已注册 handler + 17 个仅推送事件；
 * 本仓 handler 为 188 条（原版之上 +批量对比取消、服饰批量扫描、变形包列表、
 * 按需启动同步与清空、导出/移动到目录，见 D-21 / D-49 / D-51 / D-66），推送 17 条（删
 * `push.session.expired` 后 16 条，D-27；再补 `push.clothing.scanProgress`
 * 回到 17，D-49），由 `CHANNEL_COUNT` / `PUSH_COUNT` 测试守护。
 * 这里按能力域平铺，`CHANNEL` 的值即 wire 名，改动必须同步 main/preload/renderer。
 */

export const CHANNEL = {
  // ── 会员与会话（原版页面门控的依赖面；本仓本地恒放行） ──────────────
  membershipGetStatus: 'membership.getStatus',
  membershipFetchCredential: 'membership.fetchCredential',
  membershipLoadLocalCredential: 'membership.loadLocalCredential',
  membershipClearLocalCredential: 'membership.clearLocalCredential',
  sessionEnsure: 'session.ensure',
  sessionRefresh: 'session.refresh',
  sessionGetState: 'session.getState',

  // ── 启动引导与线路 ────────────────────────────────────────────────
  bootstrapRun: 'bootstrap.run',
  bootstrapGetPolicy: 'bootstrap.getPolicy',
  bootstrapGetAuthorizedRouteIds: 'bootstrap.getAuthorizedRouteIds',
  netlineList: 'netline.list',
  netlineGet: 'netline.get',
  netlineSetRuntime: 'netline.setRuntime',
  netlineSet: 'netline.set',

  // ── 页面门控（保留数据结构，本地恒放行） ──────────────────────────
  gatePresetGet: 'gate.preset.get',
  gatePresetPeek: 'gate.preset.peek',
  gatePresetClear: 'gate.preset.clear',
  gateStatisticsGet: 'gate.statistics.get',
  gateClothingGet: 'gate.clothing.get',
  gateClothingPeek: 'gate.clothing.peek',
  gateClothingClear: 'gate.clothing.clear',

  // ── 受保护能力（原版按会员拆分为胶囊；本仓本地实现） ──────────────
  capsuleAutoSelect: 'capsule.autoSelect',
  capsuleVarDiffEntries: 'capsule.varDiffEntries',
  capsuleVarDiffEntriesBatch: 'capsule.varDiffEntriesBatch',
  /** 取消进行中的批量差异（渲染层生成的 sessionId；本仓扩展，原版批量不可取消） */
  capsuleVarDiffEntriesBatchCancel: 'capsule.varDiffEntriesBatchCancel',
  capsuleMorphBegin: 'capsule.morph.begin',
  capsuleMorphEnd: 'capsule.morph.end',
  capsuleMorphAnalyze: 'capsule.morph.analyze',
  capsuleMorphList: 'capsule.morph.list',
  capsulePresetDepsBegin: 'capsule.presetDeps.begin',
  capsulePresetDepsGet: 'capsule.presetDeps.get',
  capsulePresetDepsEnd: 'capsule.presetDeps.end',

  // ── 服饰解析与缓存 ────────────────────────────────────────────────
  clothingParse: 'clothing.parse',
  clothingParseCustom: 'clothing.parseCustom',
  clothingSaveUserTags: 'clothing.saveUserTags',
  clothingGetThumbnail: 'clothing.getThumbnail',
  clothingGetThumbnailBatch: 'clothing.getThumbnailBatch',
  clothingScanForeignScene: 'clothing.scanForeignScene',
  clothingMatchForeignScene: 'clothing.matchForeignScene',
  clothingGetCache: 'clothing.getCache',
  clothingSetCache: 'clothing.setCache',
  clothingClearCache: 'clothing.clearCache',
  clothingPrepareIndex: 'clothing.prepareIndex',
  /** 批量扫描服饰（主进程内限并发，整批只写一次索引） */
  clothingScanBatch: 'clothing.scanBatch',
  clothingGetCacheMeta: 'clothing.getCacheMeta',
  clothingGetCachePage: 'clothing.getCachePage',
  clothingUnloadCache: 'clothing.unloadCache',
  clothingUpdateCacheItem: 'clothing.updateCacheItem',
  /** C-3…C-7：重复 uid / 使用率 / 材质替换 / 体积归因 / 预设引用图 */
  clothingGetInsights: 'clothing.getInsights',
  /** C-2：变体浏览（.vap 分页，含逐变体缩略图路径） */
  clothingGetVariants: 'clothing.getVariants',

  // ── 账号（仅外观，不接私有服务端） ────────────────────────────────
  accountUserRegister: 'account.userRegister',
  accountUserLogin: 'account.userLogin',
  accountVerifyPaymentForPasswordReset: 'account.verifyPaymentForPasswordReset',
  accountResetPasswordByPayment: 'account.resetPasswordByPayment',
  accountGetPurchaseTier: 'account.getPurchaseTier',
  accountCreateOrder: 'account.createOrder',
  accountQueryOrderStatus: 'account.queryOrderStatus',
  accountQueryActivationStatus: 'account.queryActivationStatus',
  accountCancelOrder: 'account.cancelOrder',
  accountGetUserInfoServer: 'account.getUserInfoServer',
  accountRestorePurchaseQuery: 'account.restorePurchaseQuery',
  accountRestorePurchaseConfirm: 'account.restorePurchaseConfirm',
  accountUseRedeemCode: 'account.useRedeemCode',

  // ── 应用与系统 ────────────────────────────────────────────────────
  appGetVersion: 'app.getVersion',
  appGetHostname: 'app.getHostname',
  appGetDeviceCode: 'app.getDeviceCode',
  appDeviceLogin: 'app.deviceLogin',
  appCheckVersionValid: 'app.checkVersionValid',
  appCheckNewVersion: 'app.checkNewVersion',
  appGetAnnouncementList: 'app.getAnnouncementList',
  appGetCarouselList: 'app.getCarouselList',
  appQuit: 'app.quit',
  appOpenDevTools: 'app.openDevTools',
  appOpenLogsFolder: 'app.openLogsFolder',

  systemCheckAdmin: 'system.checkAdmin',
  systemCheckNtfs: 'system.checkNtfs',
  systemIsDarkMode: 'system.isDarkMode',
  systemCheckVarExist: 'system.checkVarExist',
  systemConsoleLog: 'system.consoleLog',
  systemOpenUrl: 'system.openUrl',
  systemOpenUrls: 'system.openUrls',

  // ── 对话框与路径 ──────────────────────────────────────────────────
  dialogOpenFile: 'dialog.openFile',
  pathGetDirname: 'path.getDirname',
  pathGetBasename: 'path.getBasename',
  pathGetHomeDir: 'path.getHomeDir',
  pathJoin: 'path.join',
  pathSelectFile: 'path.selectFile',
  pathSelectFolder: 'path.selectFolder',
  pathSelectFolders: 'path.selectFolders',
  pathOpenFolder: 'path.openFolder',
  pathOpenFile: 'path.openFile',
  pathOpenFileLocation: 'path.openFileLocation',
  pathSaveTextFile: 'path.saveTextFile',

  // ── 本地配置存储 ──────────────────────────────────────────────────
  storeSet: 'store.set',
  storeSetObject: 'store.setObject',
  storeGet: 'store.get',
  storeGetObject: 'store.getObject',
  storeDelete: 'store.delete',
  storeKeys: 'store.keys',

  // ── 文件系统 ──────────────────────────────────────────────────────
  fsGetAllFiles: 'fs.getAllFiles',
  fsGetFilesize: 'fs.getFilesize',
  fsGetFileHash: 'fs.getFileHash',
  fsGetFolderSize: 'fs.getFolderSize',
  fsReadDirDetail: 'fs.readDirDetail',
  fsCopyFiles: 'fs.copyFiles',
  fsCopyFilesAbort: 'fs.copyFiles.abort',
  fsCopyFilesDialog: 'fs.copyFilesDialog',
  fsMoveFilesDialog: 'fs.moveFilesDialog',
  fsCheckFolderAccess: 'fs.checkFolderAccess',
  fsMoveFiles: 'fs.moveFiles',
  fsMoveFilesAbort: 'fs.moveFiles.abort',
  fsDeleteFile: 'fs.deleteFile',
  fsDeleteFiles: 'fs.deleteFiles',
  fsDeleteFilesDetailed: 'fs.deleteFilesDetailed',
  fsCheckPathExist: 'fs.checkPathExist',
  fsReadTextFile: 'fs.readTextFile',
  fsCheckFilesExist: 'fs.checkFilesExist',
  fsGetFileMtime: 'fs.getFileMtime',
  fsGetModifiedFiles: 'fs.getModifiedFiles',
  fsWatchPaths: 'fs.watchPaths',
  fsAddWatchPath: 'fs.addWatchPath',
  fsRemoveWatchPath: 'fs.removeWatchPath',
  fsCreateSymlink: 'fs.createSymlink',
  fsCreateFolderSymlink: 'fs.createFolderSymlink',

  // ── 按需启动本地同步（link-packages / depend / link-folders） ──────
  demandSyncLinks: 'demand.syncLinks',
  demandClearLinks: 'demand.clearLinks',

  // ── 下载 ──────────────────────────────────────────────────────────
  downloadGetInfo: 'download.getInfo',
  downloadStart: 'download.start',
  downloadPause: 'download.pause',
  downloadResume: 'download.resume',
  downloadStop: 'download.stop',
  downloadSkip: 'download.skip',
  downloadCancel: 'download.cancel',
  downloadVarFiles: 'download.varFiles',

  // ── 预设（pref = 预设引用文件） ───────────────────────────────────
  prefGetAllList: 'pref.getAllList',
  prefGetThumbnail: 'pref.getThumbnail',
  prefSet: 'pref.set',
  prefSetList: 'pref.setList',
  prefRemove: 'pref.remove',
  prefRemoveList: 'pref.removeList',
  prefGetVarPrefs: 'pref.getVarPrefs',
  prefClearEmpty: 'pref.clearEmpty',
  prefClearEmptyAll: 'pref.clearEmptyAll',
  prefRemoveVarPrefAll: 'pref.removeVarPrefAll',
  prefRemoveAbsolutePaths: 'pref.removeAbsolutePaths',
  prefRemoveAbsolutePath: 'pref.removeAbsolutePath',
  prefOpenDir: 'pref.openDir',

  // ── VAR 包 ────────────────────────────────────────────────────────
  varParse: 'var.parse',
  varGetContent: 'var.getContent',
  /** 读包内单个文本条目（`.vam` / `meta.json` 等）。超限或非 UTF-8 返回 null。 */
  varReadText: 'var.readText',
  varGetThumbnail: 'var.getThumbnail',
  varGetThumbnailWithPath: 'var.getThumbnailWithPath',
  varGetThumbnailPathOnly: 'var.getThumbnailPathOnly',
  varGetImageInternal: 'var.getImageInternal',
  varGetAllImages: 'var.getAllImages',
  varScanMorphFingerprints: 'var.scanMorphFingerprints',
  varHashMorphVmb: 'var.hashMorphVmb',
  varListMorphPackages: 'var.listMorphPackages',

  // ── 预设文件 ──────────────────────────────────────────────────────
  presetGetThumbnail: 'preset.getThumbnail',
  presetGetThumbnailBase64: 'preset.getThumbnailBase64',
  presetGetBirthtime: 'preset.getBirthtime',
  presetGetModifiedtime: 'preset.getModifiedtime',
  presetGetBase64: 'preset.getBase64',
  presetDelete: 'preset.delete',
  presetCopy: 'preset.copy',
  presetCopyPackages: 'preset.copyPackages',
  presetCopyWithDialog: 'preset.copyWithDialog',

  // ── 备份 ──────────────────────────────────────────────────────────
  backupDemandSave: 'backup.demand.save',
  backupDemandOpen: 'backup.demand.open',
  backupCollectionSave: 'backup.collection.save',
  backupCollectionOpen: 'backup.collection.open',
  backupCommonFolderSave: 'backup.commonFolder.save',
  backupCommonFolderOpen: 'backup.commonFolder.open',

  // ── 创作者发现 ────────────────────────────────────────────────────
  discoverGetCreatorList: 'discover.getCreatorList',
  discoverGetPromotedCreatorList: 'discover.getPromotedCreatorList',
  discoverGetCreatorWorks: 'discover.getCreatorWorks',
  discoverSearchCreator: 'discover.searchCreator',
  discoverCreateCreator: 'discover.createCreator',

  // ── 更新与设置 ────────────────────────────────────────────────────
  updateGetReleaseNotes: 'update.getReleaseNotes',
  updateIsNewerVersion: 'update.isNewerVersion',
  settingsSetPreciseDependenciesMode: 'settings.setPreciseDependenciesMode',

  // ── 图像 ──────────────────────────────────────────────────────────
  imageCompressThumbnail: 'image.compressThumbnail',

  // ── LLM（用户自填端点，默认离线） ─────────────────────────────────
  llmTestConnection: 'llm.testConnection',
  llmTestConnectionStream: 'llm.testConnectionStream',
  llmCallApi: 'llm.callApi',
  llmCallApiStream: 'llm.callApiStream',

  // ── AddonPackages 自动分类（K-5 执行方案） ────────────────────────
  classifyApply: 'classify.apply',

  // ── 游戏启动 ──────────────────────────────────────────────────────
  gameLaunch: 'game.launch'
} as const

export type ChannelName = (typeof CHANNEL)[keyof typeof CHANNEL]

/** 推送事件（main → renderer，单向）。原版 16 条下载进度 + 1 条会话失效。 */
export const PUSH = {
  downloadBatchDone: 'push.download.batchDone',
  downloadCountdownTick: 'push.download.countdownTick',
  downloadComplete: 'push.download.complete',
  downloadMessage: 'push.download.message',
  downloadPercent: 'push.download.percent',
  downloadEta: 'push.download.eta',
  downloadSpeed: 'push.download.speed',
  downloadFilename: 'push.download.filename',
  downloadProgressIndex: 'push.download.progressIndex',
  downloadIndexSuccess: 'push.download.indexSuccess',
  downloadIndexFailed: 'push.download.indexFailed',
  downloadFinished: 'push.download.finished',
  downloadRetrying: 'push.download.retrying',
  downloadSkipped: 'push.download.skipped',
  fileWatcherEvents: 'push.fs.watcherEvents',
  copyFilesProgress: 'push.fs.copyFilesProgress',
  clothingScanProgress: 'push.clothing.scanProgress'
} as const

export type PushName = (typeof PUSH)[keyof typeof PUSH]

/** 通道总数守卫：改动通道表时同步此常量，测试会校验。 */
export const CHANNEL_COUNT = Object.keys(CHANNEL).length
export const PUSH_COUNT = Object.keys(PUSH).length
