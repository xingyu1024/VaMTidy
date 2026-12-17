import ElectronStore from 'electron-store'
import { STORE_KEY, normalizeDependencyScanMode, type StoreKey } from '@vamtidy/contracts'
import type {
  CommonFoldersByRoot,
  DependencyScanMode,
  LaunchPreferences,
  LocaleCode,
  ThemeMode,
  VarFilesSortBy,
  VarFilesSortField,
  VarFilesViewMode
} from '@vamtidy/contracts'

/**
 * electron-store v11 是纯 ESM（`export default class Store`）。经 electron-vite
 * 打包成 CJS 后，`import Store from` 拿到的可能是模块命名空间对象而不是构造函数，
 * 运行期就会抛 `Store is not a constructor`。这里做一次兼容取值：
 * 优先用可直接 new 的导出，其次取 `.default`。
 *
 * 类型层面仍用 `ElectronStore` 作构造签名（它既是值也是类型），避免额外别名。
 */
const Store: typeof ElectronStore = ((
  ElectronStore as unknown as { default?: typeof ElectronStore }
).default ?? ElectronStore) as typeof ElectronStore

/** 配置 schema：键与默认值集中声明，避免各处散落字符串。 */
interface StoreSchema {
  [STORE_KEY.gameRoots]: string[]
  [STORE_KEY.activeGameRoot]: string
  [STORE_KEY.theme]: ThemeMode
  [STORE_KEY.primaryColor]: string
  [STORE_KEY.statusBarGray]: boolean
  [STORE_KEY.locale]: LocaleCode
  [STORE_KEY.noImageMode]: boolean
  [STORE_KEY.uiState]: Record<string, unknown>
  [STORE_KEY.netLine]: string
  [STORE_KEY.lastUpdateCheck]: number
  [STORE_KEY.checkUpdateOnStart]: boolean
  [STORE_KEY.downloadConcurrency]: number
  [STORE_KEY.downloadSpeedLimitKBps]: number
  [STORE_KEY.downloadDependencySavePath]: string
  [STORE_KEY.preciseDependenciesMode]: DependencyScanMode
  [STORE_KEY.dependencyPathPriority]: string[]
  [STORE_KEY.llmConfig]: Record<string, unknown>
  [STORE_KEY.announcementReadMap]: Record<string, number>
  [STORE_KEY.announcementLastFetch]: number
  [STORE_KEY.commonFolders]: CommonFoldersByRoot
  [STORE_KEY.launchPreferences]: LaunchPreferences
  [STORE_KEY.demandAutoSync]: boolean
  [STORE_KEY.demandSplitDepend]: boolean
  [STORE_KEY.demandAutoExecute]: boolean
  [STORE_KEY.demandAutoCheck]: boolean
  [STORE_KEY.varFilesPageSize]: number
  [STORE_KEY.varFilesViewMode]: VarFilesViewMode
  [STORE_KEY.varFilesSortField]: VarFilesSortField
  [STORE_KEY.varFilesSortBy]: VarFilesSortBy
}

let instance: ElectronStore<StoreSchema> | null = null

/**
 * 惰性初始化：主进程测试环境下不触碰 Electron app 路径。
 * 配置落盘位置由 electron-store 默认（userData/config.json）。
 */
export function getStore(): ElectronStore<StoreSchema> {
  if (instance) return instance
  instance = new Store<StoreSchema>({
    name: 'config',
    // 本仓的键名带点号（`app.gameRoots`、`ui.theme`…）。conf v15 默认把点号
    // 当嵌套路径解析（`_get` 会拆成 { app: { gameRoots } }），与扁平写入不一致，
    // 结果就是「写进去读不出」。关掉 dot notation，让键名按字面量存取。
    accessPropertiesByDotNotation: false,
    defaults: {
      [STORE_KEY.gameRoots]: [],
      [STORE_KEY.activeGameRoot]: '',
      [STORE_KEY.theme]: 'dark',
      [STORE_KEY.primaryColor]: '#FF7692',
      [STORE_KEY.statusBarGray]: false,
      [STORE_KEY.locale]: 'zh-CN',
      [STORE_KEY.noImageMode]: false,
      [STORE_KEY.uiState]: {},
      [STORE_KEY.netLine]: 'default',
      [STORE_KEY.lastUpdateCheck]: 0,
      [STORE_KEY.checkUpdateOnStart]: true,
      [STORE_KEY.downloadConcurrency]: 3,
      [STORE_KEY.downloadSpeedLimitKBps]: 0,
      [STORE_KEY.downloadDependencySavePath]: '',
      [STORE_KEY.preciseDependenciesMode]: 'fallback',
      [STORE_KEY.dependencyPathPriority]: [],
      [STORE_KEY.llmConfig]: {},
      [STORE_KEY.announcementReadMap]: {},
      [STORE_KEY.announcementLastFetch]: 0,
      [STORE_KEY.commonFolders]: {},
      [STORE_KEY.launchPreferences]: {},
      [STORE_KEY.demandAutoSync]: true,
      [STORE_KEY.demandSplitDepend]: false,
      [STORE_KEY.demandAutoExecute]: false,
      [STORE_KEY.demandAutoCheck]: true,
      [STORE_KEY.varFilesPageSize]: 20,
      [STORE_KEY.varFilesViewMode]: 'grid',
      [STORE_KEY.varFilesSortField]: 'createTime',
      [STORE_KEY.varFilesSortBy]: 'desc'
    }
  })
  return instance
}

/** 仅供测试：替换或重置实例。 */
export function __resetStoreForTest(next: ElectronStore<StoreSchema> | null = null): void {
  instance = next
}

/**
 * 键白名单校验：渲染层只能读写 STORE_KEY 里声明的键，
 * 防止任意键写入（原版用短码键 + 敏感键黑名单，这里改为正向白名单）。
 */
const ALLOWED: ReadonlySet<string> = new Set(Object.values(STORE_KEY) as string[])

export function isAllowedKey(key: string): key is StoreKey {
  return ALLOWED.has(key)
}

/** 库根列表，供 path-guard 使用。 */
export function getGameRoots(): string[] {
  return getStore().get(STORE_KEY.gameRoots)
}

export function getActiveGameRoot(): string {
  return getStore().get(STORE_KEY.activeGameRoot)
}

export function getPreciseDependenciesMode(): DependencyScanMode {
  const stored: unknown = getStore().get(STORE_KEY.preciseDependenciesMode)
  const mode = normalizeDependencyScanMode(stored)
  if (stored !== mode) getStore().set(STORE_KEY.preciseDependenciesMode, mode)
  return mode
}

export function setPreciseDependenciesMode(mode: DependencyScanMode): void {
  getStore().set(STORE_KEY.preciseDependenciesMode, mode)
}
