import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import {
  ALL_BUSINESS_ROUTES,
  MENU,
  STORE_KEY,
  type BusinessRoute,
  type LocaleCode,
  type ThemeMode
} from '@vamtidy/contracts'
import { api } from '../api'
import { countPackages } from '../db/repositories'
import {
  cancelLibrarySync,
  syncDependenciesInBackground,
  syncLibraryOnce
} from '../db/library-sync'
import { setLocale } from '../i18n'
import { DEFAULT_PRIMARY } from '../theme/color'

/** 主色格式守卫：只接受 `#RRGGBB`。 */
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/

/**
 * 应用级 store：主题、语言、库根、门控状态。
 *
 * 与 1.2.2 的差异（D-10）：原版启动后由服务端下发 authorizedRouteIds 再动态
 * 安装路由；本仓路由全量安装（本地恒放行），store 只负责记录 UI 状态。
 */
export const useAppStore = defineStore('app', () => {
  const theme = ref<ThemeMode>('dark')
  const systemDark = ref(
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : true
  )
  const locale = ref<LocaleCode>('zh-CN')
  /** 主色：与原版一致由用户自选，默认 #FF7692（1.2.2 实测默认值） */
  const primaryColor = ref<string>(DEFAULT_PRIMARY)
  /** 底部状态栏灰色背景（原版个性化页开关；默认 false 即主色实底） */
  const statusBarGray = ref(false)
  const gameRoots = ref<string[]>([])
  const activeGameRoot = ref('')
  /**
   * 底部状态条 `Database: N` 的数字（1.2.2 的 `databasePackageCount`）。
   * 取值来自 `PackageDatabase.packagePathTable` 的行数，不是磁盘文件数：
   * 首次同步完成前保持 0，与原版一致。
   */
  const databasePackageCount = ref(0)
  /**
   * 索引同步的**唯一状态源**（性能计划 P10）。
   *
   * 早期状态条读 `librarySync`、VAR 页自己维护 `syncing: boolean`，两边互不感知：
   * 页面转圈时状态条可能已经停了。现在两处都读这里。
   *
   * - `phase: 'idle'` 空闲
   * - `phase: 'scanning'` 第一阶段（写包行）
   * - `phase: 'dependencies'` 第二阶段（补依赖计数）
   */
  const syncState = ref<{
    phase: 'idle' | 'scanning' | 'dependencies'
    done: number
    total: number
  }>({ phase: 'idle', done: 0, total: 0 })

  /** 兼容旧字段：状态条模板读 `librarySync` 判断是否显示「正在扫描 x/y」。 */
  const librarySync = computed<{ done: number; total: number } | null>(() =>
    syncState.value.phase === 'idle'
      ? null
      : { done: syncState.value.done, total: syncState.value.total }
  )

  /** 是否有同步在跑（页面按钮的 loading 与状态条共用）。 */
  const isSyncing = computed(() => syncState.value.phase !== 'idle')

  /** 用户已点过取消：用于让状态条立刻反馈，并避免把取消误报成失败。 */
  const syncCanceled = ref(false)
  const ready = ref(false)

  /** 实际生效的深浅色：`auto` 跟随系统，其余取自身。 */
  const effectiveTheme = computed<'dark' | 'light'>(() => {
    if (theme.value !== 'auto') return theme.value
    return systemDark.value ? 'dark' : 'light'
  })

  const isDark = computed(() => effectiveTheme.value === 'dark')

  /** 当前可访问的业务路由：本仓恒为全量。 */
  const authorizedRoutes = computed<readonly BusinessRoute[]>(() => ALL_BUSINESS_ROUTES)

  function applyThemeAttr(): void {
    document.documentElement.setAttribute('data-theme', effectiveTheme.value)
  }

  async function hydrate(): Promise<void> {
    // 逐键容错：任一键读取失败（未登记 / 类型异常）不再让后面的键全部丢失。
    const read = async (key: string): Promise<unknown> => {
      try {
        return await api.store.get(key)
      } catch {
        return undefined
      }
    }
    const [storedTheme, storedLocale, roots, active, primary, grayBar] = await Promise.all([
      read(STORE_KEY.theme),
      read(STORE_KEY.locale),
      read(STORE_KEY.gameRoots),
      read(STORE_KEY.activeGameRoot),
      read(STORE_KEY.primaryColor),
      read(STORE_KEY.statusBarGray)
    ])

    if (storedTheme === 'dark' || storedTheme === 'light' || storedTheme === 'auto') {
      theme.value = storedTheme
    }
    if (storedLocale === 'zh-CN' || storedLocale === 'en-US') {
      locale.value = storedLocale
      setLocale(storedLocale)
    }
    if (Array.isArray(roots)) gameRoots.value = roots as string[]
    if (typeof active === 'string') activeGameRoot.value = active
    if (typeof primary === 'string' && HEX_COLOR.test(primary)) primaryColor.value = primary
    if (typeof grayBar === 'boolean') statusBarGray.value = grayBar

    applyThemeAttr()
    // `auto` 模式下系统切换深浅色要跟着变，否则 CSS 变量与 Naive 主题会脱节。
    if (typeof window !== 'undefined' && window.matchMedia) {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (event) => {
        systemDark.value = event.matches
        if (theme.value === 'auto') applyThemeAttr()
      })
    }
    ready.value = true
    // 与 1.2.2 的 startInitialPackageSync 一致：启动即同步库索引，
    // 完成前后状态条的 Database: N 分别为旧值/新值，不阻塞首屏。
    void refreshDatabaseCount()
    void startLibrarySync()
  }

  /**
   * 启动期库索引同步（1.2.2 的 `startInitialPackageSync`）。
   *
   * 只同步当前库根：多库根下逐个同步会让启动变慢，而用户看到的列表本来
   * 也只针对活动库根。切库时由库根 watcher 再触发一次。
   */
  async function startLibrarySync(force = false): Promise<void> {
    const root = activeGameRoot.value
    if (!root) return
    syncCanceled.value = false
    try {
      syncState.value = { phase: 'scanning', done: 0, total: 0 }
      // 分片同步：每批提交后刷新计数，状态条的 Database: N 边扫边涨（与 1.2.2 一致）
      await syncLibraryOnce(
        root,
        { force },
        (progress) => {
          syncState.value = { phase: 'scanning', done: progress.done, total: progress.total }
          void refreshDatabaseCount()
        }
      )
      await refreshDatabaseCount()
    } catch (error) {
      // 同步失败不阻断界面，但必须留痕：静默吞掉会让状态条永远停在 0
      console.error('[library-sync] 索引同步失败', error)
      syncState.value = { phase: 'idle', done: 0, total: 0 }
      return
    }

    // 用户取消：已完成的部分保留在库里，不继续跑依赖阶段
    if (syncCanceled.value) {
      syncState.value = { phase: 'idle', done: 0, total: 0 }
      await refreshDatabaseCount()
      return
    }

    // 第二阶段：依赖后台补齐，不阻塞首屏可用（性能计划 P2）。
    // 失败只影响 dependenciesCount，已由 syncDependenciesInBackground 吞掉。
    syncState.value = { phase: 'dependencies', done: 0, total: 0 }
    try {
      await syncDependenciesInBackground(root, (progress) => {
        syncState.value = {
          phase: 'dependencies',
          done: progress.done,
          total: progress.total
        }
      })
    } finally {
      syncState.value = { phase: 'idle', done: 0, total: 0 }
    }
  }

  /**
   * 取消正在跑的同步（状态条「取消」按钮，alignment-plan B1）。
   *
   * 只中断扫描；已写入库的包保留 —— 这与 1.2.2 的行为一致，
   * 也避免用户误以为「取消 = 白扫」。
   */
  function cancelSync(): void {
    const root = activeGameRoot.value
    if (!root) return
    syncCanceled.value = true
    cancelLibrarySync(root)
  }

  async function setTheme(next: ThemeMode): Promise<void> {
    theme.value = next
    applyThemeAttr()
    await api.store.set(STORE_KEY.theme, next)
  }

  /**
   * 改主色：立即生效并持久化。Naive 与 CSS 变量都跟随。
   *
   * 持久化失败必须上报（配置键未登记时 `store.set` 会抛 invalid_argument）：
   * 界面已经变色但重启后回退，静默吞错会让用户以为是随机行为。
   */
  async function setPrimaryColor(next: string): Promise<void> {
    if (!HEX_COLOR.test(next)) return
    const normalized = next.toUpperCase()
    const previous = primaryColor.value
    primaryColor.value = normalized
    try {
      await api.store.set(STORE_KEY.primaryColor, normalized)
    } catch (error) {
      primaryColor.value = previous
      throw error
    }
  }

  /** 底部状态栏灰色背景开关：立即生效并持久化（失败回滚，避免重启回退）。 */
  async function setStatusBarGray(next: boolean): Promise<void> {
    const previous = statusBarGray.value
    statusBarGray.value = next
    try {
      await api.store.set(STORE_KEY.statusBarGray, next)
    } catch (error) {
      statusBarGray.value = previous
      throw error
    }
  }

  async function setLocaleAndPersist(next: LocaleCode): Promise<void> {
    locale.value = next
    setLocale(next)
    await api.store.set(STORE_KEY.locale, next)
  }

  async function addGameRoot(path: string): Promise<void> {
    if (gameRoots.value.includes(path)) return
    gameRoots.value = [...gameRoots.value, path]
    await api.store.set(STORE_KEY.gameRoots, gameRoots.value)
    if (!activeGameRoot.value) await setActiveRoot(path)
  }

  async function removeGameRoot(path: string): Promise<void> {
    gameRoots.value = gameRoots.value.filter((r) => r !== path)
    await api.store.set(STORE_KEY.gameRoots, gameRoots.value)
    if (activeGameRoot.value === path) {
      const next = gameRoots.value[0] ?? ''
      activeGameRoot.value = next
      await api.store.set(STORE_KEY.activeGameRoot, next)
    }
  }

  async function setActiveRoot(path: string): Promise<void> {
    const previous = activeGameRoot.value
    activeGameRoot.value = path
    await api.store.set(STORE_KEY.activeGameRoot, path)
    if (previous === path) return
    // 切库后状态条的 Database: N 必须跟着换库重算，不能沿用上一个库的数量
    databasePackageCount.value = 0
    await refreshDatabaseCount()
    void startLibrarySync()
  }

  /** 重新统计已入库的 VAR 路径数（同步/清理之后调用）。 */
  async function refreshDatabaseCount(): Promise<void> {
    try {
      databasePackageCount.value = await countPackages()
    } catch {
      // 索引不可用（例如首次启动库还没打开）时保持旧值，不打断界面
    }
  }

  /** 侧栏分区默认跳转目标。 */
  function defaultPathFor(section: string): string {
    const found = MENU.find((s) => s.section === section)
    return found ? `/${found.section}/${found.defaultChild}` : '/launch/start'
  }

  return {
    theme,
    locale,
    primaryColor,
    statusBarGray,
    gameRoots,
    activeGameRoot,
    databasePackageCount,
    librarySync,
    syncState,
    isSyncing,
    syncCanceled,
    cancelSync,
    ready,
    effectiveTheme,
    isDark,
    authorizedRoutes,
    hydrate,
    setTheme,
    setPrimaryColor,
    setStatusBarGray,
    setLocale: setLocaleAndPersist,
    addGameRoot,
    removeGameRoot,
    setActiveRoot,
    startLibrarySync,
    refreshDatabaseCount,
    defaultPathFor,
    applyThemeAttr
  }
})
