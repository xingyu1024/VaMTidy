/**
 * 本地配置键 — electron-store 的唯一键表。
 *
 * 只保留自主命名的用户偏好键。
 */

export const STORE_KEY = {
  /** VaM 库根目录（可能多根） */
  gameRoots: 'app.gameRoots',
  /** 当前选中的库根 */
  activeGameRoot: 'app.activeGameRoot',
  /** 界面主题：dark / light / auto */
  theme: 'ui.theme',
  /** 主色（`#RRGGBB`）；hover/pressed 由 theme/color.ts 派生 */
  primaryColor: 'ui.primaryColor',
  /** 底部状态栏使用灰色背景（原版个性化页开关，默认主色实底） */
  statusBarGray: 'ui.statusBarGray',
  /** 界面语言 */
  locale: 'ui.locale',
  /** 无图模式：模糊所有缩略图（原版「基础设置」第一项） */
  noImageMode: 'ui.noImageMode',
  /** 侧栏折叠、表格列宽等界面记忆 */
  uiState: 'ui.state',
  /** 网络线路偏好（自主实现，仅记录用户选择） */
  netLine: 'net.line',
  /** 更新检查：最近一次检查时间 */
  lastUpdateCheck: 'update.lastCheck',
  /** 是否在启动时检查更新 */
  checkUpdateOnStart: 'update.checkOnStart',
  /** 下载并发数与限速 */
  downloadConcurrency: 'download.concurrency',
  downloadSpeedLimitKBps: 'download.speedLimitKBps',
  /** 依赖补全下载目录（原版 `download-dependency-save-path`） */
  downloadDependencySavePath: 'download.dependencySavePath',
  /** 精确依赖扫描模式（对应原版 global:set-precise-dependencies-mode） */
  preciseDependenciesMode: 'dependencies.preciseMode',
  /** 依赖获取优先级：同名文件按此目录顺序取（原版「设置依赖获取优先级」弹窗） */
  dependencyPathPriority: 'dependencies.pathPriority',
  /** LLM 端点配置（用户自填，默认空） */
  llmConfig: 'llm.config',
  /** 公告已读记录 */
  announcementReadMap: 'announcement.readMap',
  /** 公告最近拉取时间 */
  announcementLastFetch: 'announcement.lastFetch',
  /** 各库根的常用文件夹 */
  commonFolders: 'start.commonFolders',
  /** 各库根的自动/自定义游戏启动偏好 */
  launchPreferences: 'start.launchPreferences',
  /** 按需启动：方案变动后自动重建软链（原版 `demand-auto-sync`） */
  demandAutoSync: 'demand.autoSync',
  /** 按需启动：依赖放 `AddonPackages/depend` 而不是并入 `link-packages` */
  demandSplitDepend: 'demand.splitDepend',
  /** 按需启动：进入页面/资源库更新时按方案规则自动扫描新包 */
  demandAutoExecute: 'demand.autoExecute',
  /** 按需启动：进入页面时自动检测并修复方案里的失效引用 */
  demandAutoCheck: 'demand.autoCheck',
  /** VAR 文件页：每页条数（原版 `var-files-page-size`） */
  varFilesPageSize: 'varFiles.pageSize',
  /** VAR 文件页：视图模式（原版 `var-files-view-mode`） */
  varFilesViewMode: 'varFiles.viewMode',
  /** VAR 文件页：排序字段（原版 `var-files-sort-field`） */
  varFilesSortField: 'varFiles.sortField',
  /** VAR 文件页：排序方向（原版 `var-files-sort-by`） */
  varFilesSortBy: 'varFiles.sortBy'
} as const

export type StoreKey = (typeof STORE_KEY)[keyof typeof STORE_KEY]

/** 键是否属于不允许渲染层直接读写的敏感面（保留给未来的凭据隔离）。 */
export const RESERVED_STORE_KEYS: readonly string[] = []
