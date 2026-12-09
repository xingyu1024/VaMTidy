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
import {
  countPackages,
  type LibraryScanLog,
  type LibrarySyncSummary
} from '../db/repositories'
import {
  canCancelLibrarySync,
  cancelLibrarySync,
  pauseDependencySync,
  pauseLibrarySync,
  resumeDependencySync,
  resumeLibrarySync,
  syncDependenciesInBackground,
  syncLibraryOnce
} from '../db/library-sync'
import { i18n, setLocale } from '../i18n'
import { DEFAULT_PRIMARY } from '../theme/color'

/** 主色格式守卫：只接受 `#RRGGBB`。 */
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/

/** 状态条后台任务 ID：与 1.2.2 的 `PACKAGE_SYNC_TASK_ID` 同名。 */
export const PACKAGE_SYNC_TASK_ID = 'package-sync'

/** 状态条任务状态；原版成功后立即移除，失败保留供用户看到。 */
export type BackgroundTaskStatus = 'running' | 'success' | 'error'

/** 1.2.2 `backgroundTasks` 的元素形状。 */
export interface BackgroundTask {
  id: string
  title: string
  message: string
  status: BackgroundTaskStatus
  /** 原版为 `{ current, total }`；扫描进度用它，不参与展示逻辑。 */
  progress?: { current: number; total: number }
  timestamp: number
}

type BackgroundTaskInput = Omit<BackgroundTask, 'timestamp' | 'progress'> & {
  progress?: { current: number; total: number }
}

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
   * 早期状态条和 VAR 页各维护一份进度，两边互不感知：页面转圈时状态条
   * 可能已经停了。现在进度只写这里，状态条任务从同一轮同步派生。
   *
   * - `phase: 'idle'` 空闲
   * - `phase: 'scanning'` 第一阶段（写包行）
   * - `phase: 'dependencies'` 第二阶段（补依赖计数）
   */
  const syncState = ref<{
    phase: 'idle' | 'scanning' | 'dependencies'
    done: number
    total: number
    /** 暂停只停在批次边界；暂停期间同步 Promise 仍未结束。 */
    paused: boolean
  }>({ phase: 'idle', done: 0, total: 0, paused: false })

  function setSyncState(
    phase: 'idle' | 'scanning' | 'dependencies',
    done = 0,
    total = 0,
    paused = false
  ): void {
    syncState.value = { phase, done, total, paused }
  }

  /**
   * 状态条后台任务列表（1.2.2 的 `backgroundTasks`）。
   *
   * 渲染顺序就是插入/更新时间顺序；`addOrUpdateBackgroundTask` 按 id 原位
   * 替换，避免每次进度更新都让任务在状态条上跳来跳去。
   */
  const backgroundTasks = ref<BackgroundTask[]>([])

  /** 状态条「点击查看详情」弹窗开关（1.2.2 的 `showScanDetailModal`）。 */
  const showScanDetailModal = ref(false)

  /** 最近一轮扫描摘要：详情弹窗在扫描完成后仍要显示失败/跳过数。 */
  const lastLibrarySyncSummary = ref<LibrarySyncSummary | null>(null)

  /** 最近一轮逐包解析日志；弹窗表格消费，限制长度避免大库常驻内存。 */
  const SCAN_LOG_LIMIT = 500
  const scanLogs = ref<LibraryScanLog[]>([])

  /** 状态条当前是否可取消扫描（页面触发的同步也算）。 */
  const canCancelSync = computed(() => {
    const root = activeGameRoot.value
    return !!root && !syncCanceled.value && canCancelLibrarySync(root)
  })

  /** 是否有同步在跑（页面按钮的 loading 与状态条共用；暂停仍算在跑）。 */
  const isSyncing = computed(() => syncState.value.phase !== 'idle')

  const isSyncPaused = computed(() => syncState.value.paused)

  /** 只有真正在跑的扫描/依赖阶段才能暂停。 */
  const canPauseSync = computed(() => syncState.value.phase !== 'idle')

  /** 用户已点过取消：用于让状态条立刻反馈，并避免把取消误报成失败。 */
  const syncCanceled = ref(false)
  /**
   * 当前状态条任务所属的同步批次。
   *
   * 切库或页面再次触发同步时旧批次可能还在收尾；没有这个序号，旧批次的
   * 进度/成功/失败会覆盖新批次的任务（状态条显示上一轮的名字或把新任务删掉）。
   */
  let syncTaskEpoch = 0
  const ready = ref(false)

  /**
   * 新增或按 id 更新任务。
   *
   * 与 1.2.2 一致：省略的 `progress` / `status` 保留旧值，时间戳总是刷新。
   */
  function addOrUpdateBackgroundTask(task: BackgroundTaskInput): void {
    const index = backgroundTasks.value.findIndex((item) => item.id === task.id)
    const next = { ...task, timestamp: Date.now() }
    if (index === -1) {
      backgroundTasks.value.push(next)
      return
    }
    const previous = backgroundTasks.value[index]
    backgroundTasks.value.splice(index, 1, {
      ...previous,
      ...next,
      progress: task.progress ?? previous.progress,
      status: task.status ?? previous.status
    })
  }

  /** 更新已有任务；id 不存在时静默忽略（原版行为）。 */
  function updateBackgroundTask(
    id: string,
    patch: Partial<Omit<BackgroundTask, 'id' | 'timestamp'>>
  ): void {
    const index = backgroundTasks.value.findIndex((item) => item.id === id)
    if (index === -1) return
    const previous = backgroundTasks.value[index]
    backgroundTasks.value.splice(index, 1, {
      ...previous,
      ...patch,
      progress: patch.progress ?? previous.progress,
      status: patch.status ?? previous.status,
      timestamp: Date.now()
    })
  }

  function removeBackgroundTask(id: string): void {
    backgroundTasks.value = backgroundTasks.value.filter((item) => item.id !== id)
  }

  function clearBackgroundTasks(): void {
    backgroundTasks.value = []
  }

  function setShowScanDetailModal(show: boolean): void {
    showScanDetailModal.value = show
  }

  /** 结束任务：成功即移除（原版 finishBackgroundTask 语义），失败保留。 */
  function finishBackgroundTask(id: string, status: BackgroundTaskStatus, message: string): void {
    updateBackgroundTask(id, { status, message, progress: undefined })
    if (status === 'success') removeBackgroundTask(id)
  }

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
    // 文件监听：订阅推送 + 按当前库根注册（原版 FileWatcherService.reset）
    startWatcherSubscription()
    void syncWatchers()
  }

  /**
   * 跑一轮库索引扫描，并把进度挂到状态条任务上。
   *
   * 所有会触发同步的页面都走这里（VAR 刷新、下载完成、清理/分类之后），
   * 保证「状态条在扫」与「页面在扫」是同一个事实源。返回摘要供调用方
   * 展示失败数，失败时同时把任务标红保留在状态条。
   */
  async function runLibrarySync(force = false): Promise<LibrarySyncSummary | null> {
    const root = activeGameRoot.value
    if (!root) return null
    const epoch = ++syncTaskEpoch
    const isCurrent = (): boolean => epoch === syncTaskEpoch
    syncCanceled.value = false
    lastLibrarySyncSummary.value = null
    scanLogs.value = []
    // 逐包日志先攒在普通数组里，按进度节流刷进响应式状态，避免 4000 次唤醒。
    const pendingLogs: LibraryScanLog[] = []
    const flushScanLogs = (): void => {
      if (pendingLogs.length === 0) return
      const merged = [...scanLogs.value, ...pendingLogs]
      scanLogs.value = merged.slice(-SCAN_LOG_LIMIT)
      pendingLogs.length = 0
    }
    addOrUpdateBackgroundTask({
      id: PACKAGE_SYNC_TASK_ID,
      title: i18n.global.t('shell.packageSyncTitle'),
      message: i18n.global.t('shell.preparingScan'),
      status: 'running'
    })
    try {
      setSyncState('scanning')
      // 分片同步：每批提交后刷新计数，状态条的 Database: N 边扫边涨（与 1.2.2 一致）
      const summary = await syncLibraryOnce(
        root,
        {
          force,
          onLog: (entry) => {
            if (!isCurrent()) return
            pendingLogs.push(entry)
            if (pendingLogs.length >= 200) flushScanLogs()
          }
        },
        (progress) => {
          if (!isCurrent()) return
          flushScanLogs()
          const paused = syncState.value.paused
          setSyncState('scanning', progress.done, progress.total, paused)
          updateBackgroundTask(PACKAGE_SYNC_TASK_ID, {
            message: i18n.global.t(paused ? 'shell.scanPaused' : 'shell.scanning', {
              done: progress.done,
              total: progress.total
            }),
            progress: { current: progress.done, total: progress.total }
          })
          void refreshDatabaseCount()
        }
      )
      if (isCurrent()) flushScanLogs()
      await refreshDatabaseCount()
      if (!isCurrent()) return summary
      if (syncCanceled.value) {
        removeBackgroundTask(PACKAGE_SYNC_TASK_ID)
      } else {
        lastLibrarySyncSummary.value = summary
        finishBackgroundTask(
          PACKAGE_SYNC_TASK_ID,
          'success',
          i18n.global.t('shell.scanComplete')
        )
      }
      setSyncState('idle')
      return summary
    } catch (error) {
      // 同步失败不阻断界面，但必须留痕：静默吞掉会让状态条永远停在 0
      console.error('[library-sync] 索引同步失败', error)
      if (isCurrent()) {
        finishBackgroundTask(PACKAGE_SYNC_TASK_ID, 'error', i18n.global.t('shell.syncFailed'))
        setSyncState('idle')
      }
      throw error
    }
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
    const epoch = syncTaskEpoch + 1
    let summary: LibrarySyncSummary | null
    try {
      summary = await runLibrarySync(force)
    } catch {
      // runLibrarySync 已把任务标红；启动阶段不弹窗打断首屏。
      return
    }

    // 用户取消或已有新批次：已完成的部分保留在库里，不继续跑依赖阶段
    if (
      !summary ||
      syncCanceled.value ||
      activeGameRoot.value !== root ||
      syncTaskEpoch !== epoch
    ) {
      return
    }

    // 第二阶段：依赖后台补齐，不阻塞首屏可用（性能计划 P2）。
    // 失败只影响 dependenciesCount，已由 syncDependenciesInBackground 吞掉。
    setSyncState('dependencies')
    addOrUpdateBackgroundTask({
      id: PACKAGE_SYNC_TASK_ID,
      title: i18n.global.t('shell.packageSyncTitle'),
      message: i18n.global.t('shell.syncingDependencies', { done: 0, total: 0 }),
      status: 'running'
    })
    try {
      await syncDependenciesInBackground(root, (progress) => {
        if (syncTaskEpoch !== epoch) return
        const paused = syncState.value.paused
        setSyncState('dependencies', progress.done, progress.total, paused)
        updateBackgroundTask(PACKAGE_SYNC_TASK_ID, {
          message: i18n.global.t(
            paused ? 'shell.dependenciesPaused' : 'shell.syncingDependencies',
            {
              done: progress.done,
              total: progress.total
            }
          ),
          progress: { current: progress.done, total: progress.total }
        })
      })
    } finally {
      if (syncTaskEpoch === epoch) {
        finishBackgroundTask(
          PACKAGE_SYNC_TASK_ID,
          'success',
          i18n.global.t('shell.syncComplete')
        )
        setSyncState('idle')
      }
    }
  }

  /**
   * 暂停当前扫描/依赖补齐。只停在批次边界，不丢已写入的索引；
   * 与取消不同，暂停后 Promise 仍挂着，可继续。
   */
  function pauseSync(): void {
    const root = activeGameRoot.value
    if (!root) return
    const phase = syncState.value.phase
    const applied =
      phase === 'scanning'
        ? pauseLibrarySync(root)
        : phase === 'dependencies'
          ? pauseDependencySync(root)
          : false
    if (!applied) return
    syncState.value = { ...syncState.value, paused: true }
    updateBackgroundTask(PACKAGE_SYNC_TASK_ID, {
      message: i18n.global.t(
        phase === 'scanning' ? 'shell.scanPaused' : 'shell.dependenciesPaused',
        { done: syncState.value.done, total: syncState.value.total }
      )
    })
  }

  /** 继续被暂停的扫描/依赖补齐。 */
  function resumeSync(): void {
    const root = activeGameRoot.value
    if (!root) return
    const phase = syncState.value.phase
    const applied =
      phase === 'scanning'
        ? resumeLibrarySync(root)
        : phase === 'dependencies'
          ? resumeDependencySync(root)
          : false
    if (!applied) return
    syncState.value = { ...syncState.value, paused: false }
    updateBackgroundTask(PACKAGE_SYNC_TASK_ID, {
      message: i18n.global.t(
        phase === 'scanning' ? 'shell.scanning' : 'shell.syncingDependencies',
        { done: syncState.value.done, total: syncState.value.total }
      )
    })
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
    syncState.value = { ...syncState.value, paused: false }
    // 让旧批次收尾时不再写状态条；扫描会在批次边界结束。
    syncTaskEpoch++
    removeBackgroundTask(PACKAGE_SYNC_TASK_ID)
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
    else await syncWatchers()
  }

  async function removeGameRoot(path: string): Promise<void> {
    gameRoots.value = gameRoots.value.filter((r) => r !== path)
    await api.store.set(STORE_KEY.gameRoots, gameRoots.value)
    if (activeGameRoot.value === path) {
      const next = gameRoots.value[0] ?? ''
      activeGameRoot.value = next
      await api.store.set(STORE_KEY.activeGameRoot, next)
    }
    await syncWatchers()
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
  /** 无图模式：读配置后写到 `<html data-no-image>`，供 tokens.css 统一模糊缩略图。 */
  async function applyNoImageMode(): Promise<void> {
    try {
      const on = await api.store.get(STORE_KEY.noImageMode)
      document.documentElement.dataset.noImage = on === true ? 'on' : 'off'
    } catch {
      document.documentElement.dataset.noImage = 'off'
    }
  }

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

  // ── 库根文件监听（原版 FileWatcherService） ─────────────────────────
  //
  // 原版在主进程监听库根，`.var` 新增/删除/修改后 1 秒节流推送事件，
  // 渲染层收到后重扫索引。此前本仓只有主进程实现、没有订阅方，整条链路是死的：
  // 用户把 .var 拖进 AddonPackages 后界面不会更新。
  let watcherUnsubscribe: (() => void) | null = null
  let watcherSyncTimer: ReturnType<typeof setTimeout> | null = null

  /** 把监听集合同步到当前库根列表（`fs.watchPaths` 是重置语义）。 */
  async function syncWatchers(): Promise<void> {
    try {
      await api.fs.watchPaths([...gameRoots.value])
    } catch {
      // 监听失败不影响索引同步；下次库根变更会再试
    }
  }

  /**
   * 外部 `.var` 变更 → 2 秒防抖后重扫。
   *
   * 正在扫描时直接跳过：本轮扫描会带上新文件，再排一轮纯属重复。
   * 下载/分类等本进程写盘也会触发监听，但它们完成时已显式调过
   * `runLibrarySync`，这里同样被 `isSyncing` 挡住。
   */
  function scheduleWatcherSync(): void {
    if (watcherSyncTimer) clearTimeout(watcherSyncTimer)
    watcherSyncTimer = setTimeout(() => {
      watcherSyncTimer = null
      if (!activeGameRoot.value || isSyncing.value) return
      void runLibrarySync().catch(() => undefined)
    }, 2000)
  }

  function startWatcherSubscription(): void {
    if (watcherUnsubscribe) return
    watcherUnsubscribe = api.fs.onWatcherEvents(() => scheduleWatcherSync())
  }

  return {
    theme,
    locale,
    primaryColor,
    statusBarGray,
    gameRoots,
    activeGameRoot,
    databasePackageCount,
    backgroundTasks,
    packageSyncTaskId: PACKAGE_SYNC_TASK_ID,
    showScanDetailModal,
    lastLibrarySyncSummary,
    scanLogs,
    canCancelSync,
    syncState,
    isSyncing,
    isSyncPaused,
    canPauseSync,
    syncCanceled,
    pauseSync,
    resumeSync,
    cancelSync,
    addOrUpdateBackgroundTask,
    updateBackgroundTask,
    removeBackgroundTask,
    clearBackgroundTasks,
    setShowScanDetailModal,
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
    syncWatchers,
    runLibrarySync,
    startLibrarySync,
    refreshDatabaseCount,
    applyNoImageMode,
    defaultPathFor,
    applyThemeAttr
  }
})
