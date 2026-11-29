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

export interface ThumbnailResult {
  /** PNG/JPEG 字节的 base64（不含 data: 前缀） */
  base64: string
  mime: 'image/png' | 'image/jpeg'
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
  /** 缩略图在包内的路径 */
  thumbnailPath?: string
}

export interface ClothingCacheMeta {
  schemaVersion: number
  scannedAt: number
  /** 条目总数 */
  total: number
  /** 已扫描完成的 VAR 文件数 */
  scannedVars: number
}

/** 未建立索引（或索引已过期）的服饰 VAR。 */
export interface UnindexedClothingVar {
  varPath: string
  fileName: string
}

export interface ClothingPageRequest {
  keyword?: string
  /** 命中内置或用户标签 */
  tag?: string
  gender?: string
  page?: number
  pageSize?: number
}

export interface ClothingPageResult {
  items: ClothingItem[]
  total: number
  page: number
  pageSize: number
}

export interface DownloadRequest {
  url: string
  /** 目标目录绝对路径 */
  targetDir: string
  fileName?: string
}

export interface DownloadProgress {
  index: number
  fileName: string
  percent: number
  /** 字节/秒 */
  speed: number
  /** 剩余秒数，未知为 null */
  etaSeconds: number | null
}

export interface DownloadInfo {
  total: number
  completed: number
  failed: number
  skipped: number
  state: 'idle' | 'running' | 'paused' | 'stopped' | 'finished'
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
 * 形状对齐 1.2.2 VarDiffService 的返回：明细按 path localeCompare 排序，
 * crc 来自 ZIP 中央目录（CRC32），不是文件内容哈希。见
 * docs/parity/membership-paywall.md §4.5.3 与 capability-design.md §3。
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

export interface LaunchPreference {
  mode: 'auto' | 'custom'
  customPath: string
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
