/** VaM 文件与资源域的类型契约（跨 main / preload / renderer 共享）。 */

export interface GameRoot {
  /** 绝对路径 */
  path: string
  /** 用户可读别名 */
  label: string
  /** 是否通过存在性校验 */
  exists?: boolean
}

export interface VarPackageId {
  /** 作者名，如 `AcidBubbles` */
  creator: string
  /** 包名，如 `EyeMovement` */
  packageName: string
  /** 版本号，如 `12`（VaM 语义：整数递增） */
  version: string
  /** 是否带 .latest 后缀 */
  isLatest: boolean
}

export interface VarPackageInfo extends VarPackageId {
  /** 文件绝对路径 */
  filePath: string
  /** 文件名（不含目录） */
  fileName: string
  /** 字节数 */
  size: number
  /** 最后修改时间（epoch ms） */
  mtime: number
  /** 包内声明的内部类型（如 `Clothing` / `Scene` / `Morph`），来源 meta.json */
  contentTypes: string[]
  /** 是否为软链接（依赖包常见） */
  isSymlink: boolean
  /** 是否来自 addon 目录 */
  isAddon: boolean
  /**
   * 展示类型（列表的类型标签）：`looks` / `clothes` / `hair` /
   * `scene` / `plugin` / `pose` / `assets` / `other`。
   * 由包内条目路径判定，读不到条目时退回 `contentTypes`。
   */
  category?: string
  /** 包内命中的全部类型（首项为主标签） */
  categoryList?: string[]
  /** 包声明的依赖数量（meta.json `dependencies` 键数） */
  dependenciesCount?: number
  /** 被多少个已入库预设引用（原版「被需要」列；0 表示没有预设用到它） */
  requiredBy?: number
  /** 「创建时间」列：取文件创建时间，拿不到时回落 mtime */
  createTime?: number
}

export interface VarMeta {
  packageName: string
  creatorName: string
  description?: string
  screenshot?: string
  contentList?: string[]
  dependencies?: Record<string, string>
  license?: string
  [extra: string]: unknown
}

/** `var.getAllImages` 的一张包内图片（原版返回 `{ path, data }`）。 */
export interface VarImageEntry {
  /** ZIP 内相对路径 */
  path: string
  /** JPEG data URL（`data:image/jpeg;base64,...`） */
  data: string
}

export interface ThumbnailResult {
  /** PNG/JPEG/WebP 字节的 base64（不含 data: 前缀） */
  base64: string
  mime: 'image/png' | 'image/jpeg' | 'image/webp'
  /** 压缩后的实际尺寸；原图直返时缺省 */
  width?: number
  height?: number
}

export interface PresetEntry {
  /** 预设文件绝对路径 */
  filePath: string
  fileName: string
  /** 归属的 VAR 包文件名，孤立预设为 null */
  packageFile: string | null
  mtime: number
  size: number
}

export interface DirDetailEntry {
  name: string
  path: string
  isDirectory: boolean
  size: number
  mtime: number
  isSymlink: boolean
  isHidden: boolean
  isFavorite: boolean
}

export interface FolderNode {
  name: string
  path: string
  children?: FolderNode[]
  /** 该目录下命中的文件数 */
  fileCount?: number
}

export interface LibraryVarFile {
  filePath: string
  fileName: string
  dir: string
  size: number
  mtime: number
  isSymlink: boolean
  packageId: VarPackageId | null
  hash?: string
}

export interface DuplicateGroup {
  id: string
  packageName: string
  type: 'identical' | 'conflict'
  files: LibraryVarFile[]
  keeperPath: string
}

/** 自动分类执行方案（K-5）：渲染层只传已校验的库内绝对路径。 */
export interface ClassifyApplyMove {
  filePath: string
  to: string
  category?: string
  confidence?: number
  sizeBytes?: number
  reason?: string
}

export interface ClassifyApplyRequest {
  root: string
  moves: ClassifyApplyMove[]
  /** 只预演，不碰文件系统；返回同样的结果形状。 */
  dryRun?: boolean
  /** 台账记录的布局；缺省按 categoryFirst。 */
  layout?: ClassifyLayoutName
}

export type ClassifyLayoutName = 'categoryFirst' | 'authorFirst'

/** `_VaMTidy/categories.json` 的一行；撤销按 `to → from` 反向移动。 */
export interface ClassifyLedgerMove {
  from: string
  to: string
  category?: string
  confidence?: number
  sizeBytes?: number
  reason?: string
}

export interface ClassifyLedger {
  version: 1
  layout: ClassifyLayoutName
  appliedAt: number
  moves: ClassifyLedgerMove[]
}

/** `push.fs.copyFilesProgress`：搬运/分类执行进度。 */
export interface TransferProgress {
  source: 'classify' | 'fs'
  action: 'move' | 'copy'
  done: number
  total: number
  current: string
}

/**
 * `push.fs.watcherEvents`：库根文件监听事件（原版 `FileWatcherService`）。
 *
 * 原版只关心 `.var`（新增/删除/修改），并按路径去重、1 秒节流后**成批**
 * 推送一个数组；渲染层据此判断是否需要重扫索引。
 */
export interface FileWatcherEvent {
  type: 'add' | 'unlink' | 'change'
  path: string
}

/** 通用文件搬运批次结果（`fs.moveFiles` / `fs.copyFiles`）。 */
export interface TransferBatchResult {
  done: number
  skipped: number
  aborted: boolean
  failed: { path: string; reason: string }[]
}

/** VAR 文件页视图（原版 `var-files-view-mode`，默认 `grid`）。 */
export type VarFilesViewMode = 'info' | 'grid' | 'list'

/** VAR 文件页排序字段（原版 `var-files-sort-field`）。 */
export type VarFilesSortField = 'createTime' | 'fileName' | 'dependenciesCount' | 'fileSize'

/** VAR 文件页排序方向（原版 `var-files-sort-by`）。 */
export type VarFilesSortBy = 'asc' | 'desc'

/** 目标不存在时 `fs.deleteFiles*` 逐项错误文案（1.2.2 `moveFilesToTrash` 原文）。 */
export const TRASH_MISSING_ERROR = '文件不存在'

/** `fs.deleteFilesDetailed` 单条结果（1.2.2 `moveFilesToTrash` 同形）。 */
export interface TrashItemResult {
  path: string
  success: boolean
  error?: string
}

/** `fs.deleteFilesDetailed` 结果：全部成功才 `success`。 */
export interface TrashBatchResult {
  success: boolean
  results: TrashItemResult[]
  successCount: number
  failureCount: number
}

export type ClassifyApplyFailureReason = 'missing' | 'conflict' | 'error'

export interface ClassifyApplyFailure {
  filePath: string
  reason: ClassifyApplyFailureReason
  message?: string
}

export interface ClassifyApplyResult {
  dryRun: boolean
  total: number
  /** dryRun 时为「可移动数」；真实执行时为成功移动数。 */
  moved: number
  skipped: number
  failed: ClassifyApplyFailure[]
  /** 真实执行时台账写入失败（文件已移动，不能回滚，只能提示）。 */
  ledgerWarning?: string
}

export interface LibraryScanOptions {
  includeOldVersions: boolean
  checkDependencies: boolean
}

export interface LibraryScanIssue {
  path: string
  message: string
}

export interface LibraryScanResult {
  root: string
  scannedAt: number
  files: LibraryVarFile[]
  groups: DuplicateGroup[]
  skippedSymlinks: number
  issues: LibraryScanIssue[]
}

export type LibrarySizeBucketKey = 'under1mb' | '1to10mb' | '10to100mb' | '100to500mb' | 'over500mb'

export interface LibrarySizeBucket {
  key: LibrarySizeBucketKey
  count: number
  size: number
}

export interface LibraryCreatorRank {
  creator: string
  count: number
  size: number
}

export interface LibraryVersionGroup {
  packageName: string
  versions: string[]
  count: number
  size: number
}

export interface LibraryStats {
  totalVars: number
  totalSize: number
  creatorCount: number
  duplicateGroups: number
  duplicateFiles: number
  duplicateBytes: number
  multiVersionGroups: number
  sizeBuckets: LibrarySizeBucket[]
  topCreators: LibraryCreatorRank[]
  versionGroups: LibraryVersionGroup[]
}

export interface ClothingItem {
  /** 所属 VAR 文件路径 */
  varPath: string
  /** 服饰在包内的相对路径 */
  internalPath: string
  /** 服饰类型：Clothing / Hair / ClothingItem / 场景内嵌等 */
  category: string
  /** 物品名（目录末段） */
  name: string
  /** 作者（目录倒数第二段） */
  creator: string
  /** 性别分区（Female / Male 等） */
  gender: string
  /** 内置标签 */
  builtinTags: string[]
  /** 用户标签 */
  userTags: string[]
  /**
   * 用户选择「替换内置标签」时，筛选/展示不再使用 `builtinTags`。
   * 原版把这个值写在 `.vam` 同名 `.prefs` 旁车里。
   */
  replaceBuiltInTags?: boolean
  /** 缩略图在包内的路径 */
  thumbnailPath?: string
  /**
   * `.vam` 里声明的全局身份（`作者:物品名`）。**读不到 `.vam` 时为 undefined**
   * —— 这条目录就不是一个真正的物品定义（如纯贴图覆盖包）。
   */
  uid?: string
  /** `uid.toLowerCase()`，去重主键（实测 7 例仅大小写不同的身份分歧） */
  uidKey?: string
  /** `.vam` 的 `itemType`（`ClothingFemale` / `ClothingMale`） */
  itemType?: string
  /** `.vam` 在包内的路径，供「原文」抽屉按条目读取 */
  vamPath?: string
  /** `.vam` 的原始 `tags` 字符串（74% 为空，**不可作筛选主依据**） */
  rawTags?: string
  /** 该物品目录下的 `.vap` 变体（C-2），最多列 500 个（实测最多 452） */
  variants?: { internalPath: string; name: string; thumbnailPath?: string }[]
  /** 物品相关文件（.vab/.vaj/贴图/变体）的近似占用，C-5 */
  sizeBytes?: number
  /** 无 `.vam`/`.vaj` 的纯贴图覆盖目录（C-6），不计入服饰总数 */
  textureOnly?: boolean
  /** 被多少个服装预设引用（C-4）；undefined = 未扫描/未知，0 = 从未使用 */
  usageCount?: number
  /**
   * 来源：`var`（AddonPackages 内的 VAR，默认）或 `custom`（游戏目录
   * `Custom/Clothing` 下的散装资产，`varPath` 是目录而不是包）。
   */
  source?: 'var' | 'custom'
  /**
   * 跨包聚合后的副本数（D-25）：同一 `uidKey` 出现在多个包时合并为一条，
   * 这里是副本数量。`undefined` / 1 表示未聚合或只有一份。
   */
  packageCount?: number
  /** 聚合时被合并的其它包（文件名），用于提示「另有 N 个包提供同一件」 */
  otherPackages?: string[]
}

/**
 * 场景 / 服饰预设里的一条服饰引用。
 *
 * `packagePath`（场景 JSON 的 `id`）是**引用时的包路径**，包升级后就会失配；
 * `internalId`（`作者:物品名`）才是身份，匹配一律用它。
 */
export interface SceneClothingRef {
  packagePath: string
  internalId: string
  enabled: boolean
}

/**
 * 变形分类结果。
 *
 * 形状与 `@vamtidy/vam-formats` 的 `MorphSummary` / `MorphItem` 一致；
 * 这里重声明是因为 contracts 不依赖 vam-formats（依赖方向单向）。
 * `preloadMorphs` 恒为 null —— 实测 1,206 个 `meta.json` 无一带该字段。
 */
export interface MorphSummary {
  morphCount: number
  preloadMorphs: boolean | null
  isMorphOnly: boolean
  byGender: { female: number; male: number; other: number }
}

export interface MorphItem {
  name: string
  relPath: string
  gender: 'female' | 'male' | 'other'
  size: number
}

/** `.vmb` 指纹（中央目录 CRC32 + size），用于变形重复分组。 */
export interface MorphFingerprint {
  /** `Custom/Atom/Person/Morphs/` 之后的小写相对路径，去掉 `.vmb` */
  key: string
  crc: number
  size: number
}

export interface MorphFingerprintScan {
  ok: boolean
  morphs: MorphFingerprint[]
}

export interface ClothingCacheMeta {
  schemaVersion: number
  scannedAt: number
  /** 服饰条目总数（不含纯贴图覆盖目录） */
  total: number
  /** 已扫描完成的 VAR 文件数 */
  scannedVars: number
  /** 纯贴图覆盖目录数（C-6） */
  textureCount: number
}

/** 未建立索引（或索引已过期）的服饰 VAR。 */
export interface UnindexedClothingVar {
  varPath: string
  fileName: string
}

/**
 * 服饰扫描候选（来自 VAR 索引，不再打开 ZIP 判断）。
 *
 * `fileSize` / `fileMtimeMs` 取 `basePackageTable` 已入库的值；未知时为 0，
 * 主进程会把它当作「索引未命中」直接列入待扫描。
 */
export interface ClothingScanCandidate {
  varPath: string
  fileSize?: number
  fileMtimeMs?: number
}

/** `clothing.scanBatch` 请求：整批在主进程内限并发完成，只写一次索引。 */
export interface ClothingScanRequest {
  paths: string[]
  gameRoot?: string
}

/** `push.clothing.scanProgress`：服饰批量扫描进度。 */
export interface ClothingScanProgress {
  done: number
  total: number
  current: string
  failed: number
}

export interface ClothingScanFailure {
  path: string
  message: string
}

export interface ClothingScanResult {
  scanned: number
  failed: ClothingScanFailure[]
}

/**
 * 散装服饰盘点结果（`clothing.parseCustom`）。
 *
 * 散装 = 游戏目录 `Custom/Clothing/<性别>/<作者>/<物品>/` 下的 `.vam`，
 * 不装在 VAR 里；不进 VAR 索引（索引主键是 varPath，散装条目没有包）。
 * `invalid` 是读到但解析失败的 `.vam` 数，页面必须如实显示，不能当成 0 件。
 */
export interface ClothingLooseResult {
  items: ClothingItem[]
  invalid: number
}

export interface ClothingPageRequest {
  keyword?: string
  /** 命中内置或用户标签 */
  tag?: string
  gender?: string
  /** 库根；传了才会扫描本地服装预设以填充 usageCount / usage 过滤 */
  root?: string
  /** used / unused：按 C-4 的预设引用状态过滤 */
  usage?: 'used' | 'unused'
  /** true 只返回纯贴图覆盖目录；缺省只返回真实服饰 */
  textureOnly?: boolean
  page?: number
  pageSize?: number
}

/**
 * 单个 VAR 的服饰构成（服饰设计 §4.2 包内容速览）。
 *
 * 只对**当前页出现的 VAR** 计算并随分页返回，避免每次筛选都把整库
 * 摘要序列化过 IPC（4k 个包会让响应多出几百 KB）。
 */
export interface ClothingVarSummary {
  /** 真实服饰条目数（不含纯贴图覆盖目录） */
  clothing: number
  /** 该 VAR 内全部 `.vap` 变体数 */
  variants: number
  /** 纯贴图覆盖目录数（C-6） */
  textures: number
  /** 该 VAR 内服饰相关条目解压前体积合计 */
  sizeBytes: number
}

export interface ClothingPageResult {
  items: ClothingItem[]
  total: number
  page: number
  pageSize: number
  /** key 为 `varPath`，只覆盖当前页出现的包 */
  varSummaries?: Record<string, ClothingVarSummary>
}

/** C-2：变体浏览的一条（一个 `.vap`）。 */
export interface ClothingVariantEntry {
  variantPath: string
  name: string
  varPath: string
  itemInternalPath: string
  itemName: string
  uid?: string
  gender: string
  /** `.vap` 旁同名图片（C-2 实测命名） */
  thumbnailPath?: string
  /** 无变体图时回退物品缩略图 */
  fallbackThumbnailPath?: string
}

export interface ClothingVariantPageRequest {
  keyword?: string
  gender?: string
  page?: number
  pageSize?: number
}

export interface ClothingVariantPageResult {
  variants: ClothingVariantEntry[]
  total: number
  page: number
  pageSize: number
}

/** C-3：同一 uidKey 的跨包副本（同包双性别组不进入该列表）。 */
export interface ClothingDuplicateEntry {
  varPath: string
  fileName: string
  internalPath: string
  vamPath?: string
  uid: string
  gender: string
  sizeBytes: number
  usageCount?: number
}

export interface ClothingDuplicateGroup {
  uidKey: string
  uid: string
  /** 原始 uid 集合；大小写不同会在这里出现多个 */
  uidVariants: string[]
  entries: ClothingDuplicateEntry[]
  /** 出现的不同 VAR 数；>=2 才是跨包重复 */
  packageCount: number
  /** 条目数 - 1，与设计文档「多余条目」口径一致 */
  extraEntries: number
  totalSizeBytes: number
}

export interface ClothingDuplicateSummary {
  groups: number
  extraEntries: number
  /** 跨包组 / 仅同包组（同包多性别），后者只统计、不出现在列表中 */
  crossPackageGroups: number
  samePackageGroups: number
}

/** C-7：预设里的单条服饰引用。 */
export interface ClothingPresetRefDetail {
  internalId: string
  enabled: boolean
  missing: boolean
}

export interface ClothingPresetGraph {
  presetPath: string
  presetName: string
  refs: ClothingPresetRefDetail[]
  refCount: number
  missingCount: number
}

/** C-4：预设引用汇总。 */
export interface ClothingUsageSummary {
  presetCount: number
  refCount: number
  usedUids: number
  knownUids: number
  unusedUids: number
  missingRefs: number
}

export interface ClothingTextureMatch {
  varPath: string
  fileName: string
  internalPath: string
  name: string
  uid?: string
}

/** C-6：无 `.vam`/`.vaj` 的覆盖目录及其跨包同名物品。 */
export interface ClothingTextureEntry {
  varPath: string
  fileName: string
  internalPath: string
  name: string
  creator: string
  sizeBytes: number
  matches: ClothingTextureMatch[]
}

export type ClothingSizeKind = 'texture' | 'mesh' | 'manifest' | 'variants' | 'other'

export interface ClothingSizeBucket {
  kind: ClothingSizeKind
  count: number
  sizeBytes: number
}

export interface ClothingSizeFile {
  varPath: string
  fileName: string
  internalPath: string
  sizeBytes: number
  kind: ClothingSizeKind
}

export interface ClothingSizePackage {
  varPath: string
  fileName: string
  totalBytes: number
}

/** C-3…C-7 一次聚合；按库根计算，不写回索引。 */
export interface ClothingInsights {
  duplicates: ClothingDuplicateGroup[]
  duplicateSummary: ClothingDuplicateSummary
  usage: ClothingUsageSummary
  presets: ClothingPresetGraph[]
  textures: ClothingTextureEntry[]
  size: {
    totalBytes: number
    byType: ClothingSizeBucket[]
    topFiles: ClothingSizeFile[]
    topPackages: ClothingSizePackage[]
  }
}

/**
 * Hub 包信息（`download.getInfo` 的返回项）。
 *
 * 字段名与 1.2.2 的 `hub.virtamate.com/citizenx/api.php` 响应一致。
 * Hub 查不到的包返回原版的占位形状（所有值为字符串 `"null"`），
 * 调用方据此区分「无下载地址」而不是拿 `undefined` 猜。
 */
export interface HubPackageInfo {
  filename: string
  file_size: string
  licenseType: string
  package_id: string
  resource_id: string
  username: string
  downloadUrl: string
}

/** 外部浏览器批量打开（原版 browserDownloadStart 的参数）。 */
export interface BrowserDownloadRequest {
  urls: string[]
  /** 每批之间等待的秒数，默认 15 */
  intervalSeconds?: number
  /** 每批打开的数量，默认 5 */
  batchSize?: number
}

export interface BrowserBatchProgress {
  indexStart: number
  indexEnd: number
  total: number
}

export interface BrowserCountdownTick {
  remaining: number
}

export interface DownloadRetryInfo {
  attempt: number
  maxRetries: number
  error: string
}

export interface DownloadIndexFailure {
  index: number
  url: string
  error: string
}

/** `download.varFiles` 的完成汇总（失败/跳过逐项已通过推送报告）。 */
export interface DownloadBatchResult {
  started: number
  completed: number
  failed: number
  skipped: number
}

export type ThemeMode = 'dark' | 'light' | 'auto'

export type LocaleCode = 'zh-CN' | 'en-US'

export const DEPENDENCY_SCAN_MODE = ['off', 'full', 'fallback'] as const
export type DependencyScanMode = (typeof DEPENDENCY_SCAN_MODE)[number]

export interface DepParseResult {
  dependencies: string[]
  mode: DependencyScanMode
  viaMeta: boolean
  scannedEntries: number
  skipped: { path: string; reason: string }[]
}

export interface DependencySession {
  sessionId: string
  total: number
  mode: DependencyScanMode
}

/**
 * VAR 差异对比（capsule.varDiffEntries / varDiffEntriesBatch）。
 * 明细按 path localeCompare 排序，crc 来自 ZIP 中央目录（CRC32），
 * 不是文件内容哈希。
 */
export interface VarDiffAdded {
  path: string
  status: 'added'
  sizeB: number
  crcB: number
}

export interface VarDiffRemoved {
  path: string
  status: 'removed'
  sizeA: number
  crcA: number
}

export interface VarDiffModified {
  path: string
  status: 'modified'
  sizeA: number
  sizeB: number
  crcA: number
  crcB: number
}

export type VarDiffEntry = VarDiffAdded | VarDiffRemoved | VarDiffModified

export interface VarDiffCounts {
  addedCount: number
  removedCount: number
  modifiedCount: number
  unchangedCount: number
}

export interface VarDiffResult {
  totalA: number
  totalB: number
  fileSizeA: number
  fileSizeB: number
  added: VarDiffAdded[]
  removed: VarDiffRemoved[]
  modified: VarDiffModified[]
  unchanged: number
  summary: VarDiffCounts
}

/** 批量对比：单组失败以 { error } 占位，不拖垮整批（D-21）。 */
export type VarDiffBatchItem = VarDiffResult | { error: string }

export function normalizeDependencyScanMode(value: unknown): DependencyScanMode {
  if (value === true) return 'full'
  if (value === 'off' || value === 'full' || value === 'fallback') return value
  return 'fallback'
}

export interface AppVersions {
  app: string
  electron: string
  chrome: string
  node: string
}

export interface ReleaseInfo {
  version: string
  name: string
  notes: string
  publishedAt: string
  url: string
  isNewer: boolean
}

export interface PageGate {
  /** 门控标识（如 preset / statistics / clothing） */
  pageId: string
  /** 本仓恒为 true；保留字段以对齐原版 UI 形态 */
  unlocked: boolean
  features: string[]
}

export interface SessionState {
  signedIn: boolean
  /** 本仓不接服务端，恒为 'local' */
  source: 'local'
  expiresAt: number | null
}

export interface CommonFolder {
  id: string
  label: string
  path: string
}

export type CommonFoldersByRoot = Record<string, CommonFolder[]>

/**
 * 某个库根的启动选择（与 1.2.2 的 `start-setting-radio` +
 * `start-setting-custom-radiogroup-ios-<id>` 两个配置键同义）。
 *
 * 原版存的是**启动文件名**（radio 的 value），自定义项按库根追加到列表；
 * 启动时把文件名拼回库根，取不到就退回 `DEFAULT_START_FILE`。
 */
export interface LaunchPreference {
  /** 选中的启动文件名；空串表示未选（按 `VaM.exe` 兜底） */
  fileName: string
  /** 用户手动添加的启动文件名（仅本库根有效） */
  customFiles: string[]
}

export type LaunchPreferences = Record<string, LaunchPreference>

export interface GameLaunchRequest {
  root: string
  targetPath?: string
}

export interface GameLaunchResult {
  launched: true
  targetPath: string
}

export interface CommonFolderExportResult {
  exported: true
  path: string
}

export interface CommonFolderImportResult {
  imported: number
  total: number
}

export interface AnnouncementItem {
  id: string
  titleKey: string
  bodyKey: string
  publishedAt: string
  route?: string
  source: 'local'
}

export interface CarouselItem {
  id: string
  titleKey: string
  descriptionKey: string
  actionLabelKey: string
  route: string
  tone: 'rose' | 'violet' | 'teal'
}

/**
 * VaM 引用文件类型（`AddonPackagesFilePrefs/` 下）。
 *
 * 语义以 VaM 实测为准（反编译 `FileEntry.SetFavorite` / `SetHidden`）：
 * - `fav` / `hide` 是**空标记文件**，存在即状态；
 * - `pref` 是 JSON（插件启用状态等），命名为 `<uid>.prefs`。
 *
 * 放在 contracts 而不是 main：preload 与渲染层都要按这个字面量调用。
 */
export type PrefKind = 'fav' | 'hide' | 'pref'

/** 单条软链创建失败（按需启动本地同步）。 */
export interface DemandLinkFailure {
  linkPath: string
  targetPath: string
  /** Node 错误码（`EPERM` / `EACCES` / `ENOENT` / `ENOTSUP` …） */
  code: string
  message: string
}

/**
 * 按需启动「生成链接」的本地同步请求（1.2.2 `create-symlink` /
 * `create-folder-symlink` 的合并入口）。
 *
 * 原版把三个目录一起重建：`AddonPackages/link-packages`（选中包）、
 * `AddonPackages/depend`（依赖，`splitDepend` 为真时）、
 * `AddonPackages/link-folders`（文件夹）。
 */
export interface DemandSyncRequest {
  /** 目标库根（必须是已配置库根，主进程会再校验一次） */
  gameRoot: string
  /** 选中方案涉及的 VAR 绝对路径 */
  varPaths: string[]
  /** 依赖 VAR 绝对路径 */
  dependencyPaths: string[]
  /** 文件夹绝对路径 */
  folderPaths: string[]
  /** true：依赖单独放 `depend/`；false：并入 `link-packages/` */
  splitDepend: boolean
}

export interface DemandSyncResult {
  /** 全部成功为 true；有任一失败为 false（失败明细见 `failed`） */
  ok: boolean
  /** 成功建立的软链数（文件 + 目录） */
  linked: number
  /** 因 `AddonPackages` 已有同名包而跳过的数量 */
  skipped: number
  failed: DemandLinkFailure[]
}

/**
 * LLM 端点配置。
 *
 * **本仓不内置任何厂商**——原版实测 `openai`/`anthropic`/`deepseek` 在其 main
 * 进程里 0 命中，只有 `baseUrl`/`apiKey`/`chat/completions`，说明也是用户自填。
 *
 * `baseUrl` 允许 `http`（本地 Ollama / LM Studio 常见），但 host 必须先在
 * 设置里登记进运行时白名单，见 `main/net/whitelist.ts`。
 */
export interface LlmConfig {
  baseUrl?: string
  apiKey?: string
  model?: string
}

/** 单条对话消息（OpenAI 兼容格式，绝大多数自建端点都支持）。 */
export interface LlmMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface LlmCallRequest {
  config: LlmConfig
  messages: LlmMessage[]
  /** 默认 0.7 */
  temperature?: number
  /** 默认 1024 */
  maxTokens?: number
  /** 超时毫秒，默认 60000 */
  timeoutMs?: number
}

export interface LlmCallResult {
  /** 助手回复文本 */
  content: string
  /** 端点上报告的模型名（有些自建端点不回） */
  model?: string
  /** 消耗的 token 数（有些端点不回） */
  usage?: { prompt: number; completion: number }
}

/** 流式回调的单块。 */
export interface LlmStreamChunk {
  /** 本次增量文本（可能为空） */
  delta: string
  /** 是否结束 */
  done: boolean
}
