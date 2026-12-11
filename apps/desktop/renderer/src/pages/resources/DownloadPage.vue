<script setup lang="ts">
import { computed, h, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import {
  NButton,
  NCheckbox,
  NDataTable,
  NIcon,
  NInput,
  NInputGroup,
  NModal,
  NProgress,
  NSpin,
  NTag,
  NRadio,
  NRadioGroup,
  useDialog,
  useMessage,
  type DataTableColumns
} from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import Panel from '../../components/common/Panel.vue'
import TagTabs from '../../components/common/TagTabs.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import DownloadListModal from '../../components/common/DownloadListModal.vue'
import VarPickerModal from '../../components/download/VarPickerModal.vue'
import PresetPickerModal from '../../components/download/PresetPickerModal.vue'
import MissingDepsPanel from '../../components/download/MissingDepsPanel.vue'
import { api, ApiError } from '../../api'
import { queryPackages } from '../../db/repositories'
import { dependencyPackageBaseName, matchDependencyFiles } from '../../utils/preset-dependencies'
import { useAppStore } from '../../stores/app'

/**
 * 下载（原版 download）。
 *
 * 两个真实下载入口，语义对齐 1.2.2：
 * - `download.varFiles`：进程内 HTTP 队列，进度/速度/ETA/文件名全部走推送；
 * - `download.start`：外部浏览器分批打开链接（只有批次与倒计时推送）。
 *
 * 版面按 1.2.2 实测 DOM 重排（2026-11-29）：四个下划线标签 +
 * 包依赖大卡片空态 + 右 360px 缺失依赖侧栏。
 */

const { t } = useI18n()
const message = useMessage()
const dialog = useDialog()
const appStore = useAppStore()

interface DownloadRow {
  id: string
  fileName: string
  percent: number
  speed: number
  etaSeconds: number | null
  status: 'queued' | 'running' | 'done' | 'failed'
}

/**
 * 标签 key 与 1.2.2 一致（`['var', 'specify', 'local', 'missing']`），
 * 这样 `?tab=var` / `?tab=missing` 这类原版跳转链接能直接生效。
 */
type TabKey = 'var' | 'specify' | 'local' | 'missing'

const route = useRoute()
const router = useRouter()

const TAB_KEYS: readonly TabKey[] = ['var', 'specify', 'local', 'missing']

function tabFromQuery(value: unknown): TabKey | null {
  return typeof value === 'string' && (TAB_KEYS as readonly string[]).includes(value)
    ? (value as TabKey)
    : null
}

const activeTab = ref<TabKey>(tabFromQuery(route.query.tab) ?? 'var')
const rows = ref<DownloadRow[]>([])
const counters = ref({ total: 0, failed: 0, skipped: 0 })
const processed = ref(0)
const progressMessage = ref('')
const lastFailure = ref('')
const activeDownload = ref(false)
const resolving = ref(false)

/** 包依赖下载：来源 + 分析结果（原版「已选包（用于解析依赖）」）。 */
const showVarPicker = ref(false)
const showPresetPicker = ref(false)
const packageVarSources = ref<string[]>([])
const packagePresetSources = ref<string[]>([])
const analysisLoading = ref(false)
const analysisReferenced = ref(0)
const analysisMissing = ref<string[]>([])
const analysisSelected = ref<Set<string>>(new Set())
const analysisHub = ref<Map<string, HubResult | null>>(new Map())
const analysisHubLoaded = ref(false)
let analysisToken = 0

/** 检索缺失依赖：扫描范围（库根）。扫描与结果展示在 `MissingDepsPanel` 内。 */
const scanScopeRoots = ref<string[]>([])

/**
 * 检索缺失依赖 →「发送到下载模块」的直达依赖清单（原版 `downloadVarDependencyDirect`）。
 *
 * 原版把这批依赖写进 store 后跳到「包依赖下载」，`useVarDependency` 在挂载时
 * 看到 `direct=true` 就不再重新读来源包的依赖，直接拿这份清单去查 Hub。
 * 这里同样：下一次分析消费掉该清单，之后手动「重新分析」回到按来源包解析的口径。
 */
const directDeps = ref<string[] | null>(null)

const browserState = ref<{
  remaining: number
  indexStart: number
  indexEnd: number
  total: number
} | null>(null)

/**
 * 指定包下载（原版双栏：左搜索结果 / 右「准备下载」）。
 *
 * 原版输入框是 `[作者名].[包名].[版本号]`（大小写敏感），可勾「搜索最新版本」忽略版本号。
 * 搜索结果卡每行显示 文件名 / 作者 / 许可证类型 / 文件大小 + 移除 / 添加；
 * 右栏「准备下载（N）」列出已选包，点「下载所选」走 HTTP 队列。
 */
interface HubResult {
  filename: string
  fileSize: string
  licenseType: string
  username: string
  downloadUrl: string
}
const hubKeyword = ref('')
const hubLatestOnly = ref(false)
const hubSearching = ref(false)
const hubSearched = ref(false)
const hubResults = ref<HubResult[]>([])
const prepared = ref<HubResult[]>([])
const showPreparedModal = ref(false)
const HUB_RESULTS_KEY = 'vamtidy.download.hubResults'

/**
 * 从本地导入（原版三步：来源 / 配置扫描 / 确认并导入）。
 *
 * 与旧实现（选一个 .var 直接复制）不同：原版先收集来源 → 统计依赖总数 →
 * 指定扫描目录与导入目录 → 点「开始导入」才真正复制。这里保持同一顺序，
 * 复制仍走 `fs.copyFiles`（可中断 + 跨域守卫）。
 */
interface LocalSource {
  path: string
  name: string
}
const localSources = ref<LocalSource[]>([])
const localPresetSources = ref<LocalSource[]>([])
const localAllSources = computed(() => [...localSources.value, ...localPresetSources.value])
const IMPORT_SCAN_PATH_KEY = 'vamtidy.download.importScanPath'
const IMPORT_PATH_KEY = 'vamtidy.download.importPath'

const scanPath = ref('')
const importPath = ref('')
const localScanFiles = ref<string[]>([])
const localDependencyNames = ref<string[]>([])
const localScanFound = computed(() => localScanFiles.value.length)
const localDependencyTotal = computed(() => localDependencyNames.value.length)
const localMatchedFiles = computed(() =>
  matchDependencyFiles(localDependencyNames.value, localScanFiles.value)
)
const localMatchedCount = computed(() => localMatchedFiles.value.length)

const showImportConfirm = ref(false)
const importPhase = ref<'confirm' | 'progress' | 'done'>('confirm')
const importOverwrite = ref<'skip' | 'overwrite'>('skip')
const importing = ref(false)
const importCancelling = ref(false)
const importProgress = ref<{ done: number; total: number; current: string } | null>(null)
const importResult = ref<{ copied: number; skipped: number; failed: number }>({
  copied: 0,
  skipped: 0,
  failed: 0
})
const importPairs = ref<{ from: string; to: string; exists: boolean }[]>([])

const importPercent = computed(() => {
  const progress = importProgress.value
  if (!progress || progress.total === 0) return 0
  return Math.round((progress.done / progress.total) * 100)
})

const unsubscribers: (() => void)[] = []

const tabs = computed(() => [
  { key: 'var', label: t('pages.download.tabs.package') },
  { key: 'specify', label: t('pages.download.tabs.specified') },
  { key: 'local', label: t('pages.download.tabs.local') },
  { key: 'missing', label: t('pages.download.tabs.missing') }
])

const statusLabel = computed<Record<DownloadRow['status'], string>>(() => ({
  queued: t('pages.download.queued'),
  running: t('pages.download.running'),
  done: t('pages.download.finished'),
  failed: t('pages.download.failed')
}))

/** 下载目标：活动库根的 AddonPackages（路径守卫会再校验一次）。 */
const targetDir = computed(() => {
  const root = appStore.activeGameRoot
  if (!root) return ''
  return `${root.replace(/[\\/]+$/, '')}/AddonPackages`
})

const counterItems = computed(() => [
  {
    key: 'queued',
    label: t('pages.download.queued'),
    value: Math.max(counters.value.total - processed.value, 0)
  },
  {
    key: 'finished',
    label: t('pages.download.finished'),
    value: Math.max(processed.value - counters.value.failed, 0)
  },
  { key: 'failed', label: t('pages.download.failed'), value: counters.value.failed }
])

function formatSpeed(bytesPerSec: number): string {
  if (!bytesPerSec) return '—'
  const mb = bytesPerSec / 1024 / 1024
  return mb >= 1 ? `${mb.toFixed(1)} MB/s` : `${(bytesPerSec / 1024).toFixed(0)} KB/s`
}

function formatEta(seconds: number | null): string {
  if (seconds === null) return '—'
  if (seconds < 60) return `${Math.round(seconds)}s`
  const minutes = Math.floor(seconds / 60)
  const rest = Math.round(seconds % 60)
  return `${minutes}m ${rest}s`
}

const columns = computed<DataTableColumns<DownloadRow>>(() => [
  { title: t('pages.download.colFile'), key: 'fileName', ellipsis: { tooltip: true } },
  {
    title: t('pages.download.colProgress'),
    key: 'percent',
    width: 160,
    render: (row) => h(NProgress, { type: 'line', percentage: row.percent, height: 8 })
  },
  {
    title: t('pages.download.colSpeed'),
    key: 'speed',
    width: 110,
    render: (row) => formatSpeed(row.speed)
  },
  {
    title: t('pages.download.colEta'),
    key: 'etaSeconds',
    width: 90,
    render: (row) => formatEta(row.etaSeconds)
  },
  {
    title: t('pages.download.colStatus'),
    key: 'status',
    width: 100,
    render: (row) =>
      h(NTag, { size: 'small', bordered: false }, { default: () => statusLabel.value[row.status] })
  }
])

function ensureRow(): DownloadRow {
  let row = rows.value[0]
  if (!row) {
    row = {
      id: `batch-${Date.now()}`,
      fileName: t('pages.download.running'),
      percent: 0,
      speed: 0,
      etaSeconds: null,
      status: 'queued'
    }
    rows.value = [row]
  }
  return row
}

function setBatchCounters(total: number): void {
  counters.value = { total, failed: 0, skipped: 0 }
  processed.value = 0
  lastFailure.value = ''
  progressMessage.value = ''
}

/** 队列完成后把新文件写进 PackageDatabase，并刷新状态条 Database: N。 */
async function refreshLibraryAfterDownload(): Promise<void> {
  const root = appStore.activeGameRoot
  if (!root) return
  try {
    await appStore.runLibrarySync(true)
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

function startVarDownload(urls: string[], label: string, filenames?: string[]): void {
  if (urls.length === 0) return
  if (!targetDir.value) {
    message.warning(t('pages.start.noRoot'))
    return
  }
  if (activeDownload.value) {
    message.warning(t('pages.download.alreadyRunning'))
    return
  }
  activeDownload.value = true
  setBatchCounters(urls.length)
  rows.value = [
    {
      id: `batch-${Date.now()}`,
      fileName: label,
      percent: 0,
      speed: 0,
      etaSeconds: null,
      status: 'queued'
    }
  ]
  void api.download
    .varFiles(urls, targetDir.value, filenames)
    .then((result) => {
      processed.value = result.completed + result.failed
      counters.value.failed = result.failed
      counters.value.skipped = result.skipped
      const row = rows.value[0]
      if (row) {
        row.percent = result.failed > 0 ? row.percent : 100
        row.status = result.failed > 0 ? 'failed' : 'done'
      }
      if (result.failed === 0)
        message.success(t('pages.download.downloadDone', { n: result.completed }))
    })
    .catch((error) => {
      const row = rows.value[0]
      if (row) row.status = 'failed'
      if (error instanceof ApiError && error.code === 'aborted') {
        message.info(t('pages.download.downloadCanceled'))
        return
      }
      message.error(error instanceof Error ? error.message : String(error))
    })
    .finally(() => {
      activeDownload.value = false
    })
}

async function cancelDownload(): Promise<void> {
  try {
    const canceled = await api.download.cancel()
    if (!canceled) message.info(t('pages.download.nothingToCancel'))
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

/** Hub 查询 → 拿到下载地址与包文件名；查不到的包以 `"null"` 占位返回。 */
async function resolveUrls(
  names: string[]
): Promise<{ urls: string[]; filenames: string[] } | null> {
  const clean = [...new Set(names.map((name) => name.trim()).filter(Boolean))]
  if (clean.length === 0) return { urls: [], filenames: [] }
  if (!targetDir.value) {
    message.warning(t('pages.start.noRoot'))
    return null
  }
  resolving.value = true
  try {
    const infos = await api.download.info(clean)
    if (!infos) {
      message.error(t('pages.download.hubLookupFailed'))
      return null
    }
    const urls: string[] = []
    const filenames: string[] = []
    for (const info of infos) {
      if (!info.downloadUrl || info.downloadUrl === 'null' || info.filename === 'null') continue
      urls.push(info.downloadUrl)
      filenames.push(info.filename)
    }
    if (urls.length === 0) {
      message.warning(t('pages.download.noResolvedUrls', { n: clean.length }))
      return null
    }
    if (urls.length < clean.length) {
      message.warning(
        t('pages.download.partialResolved', {
          found: urls.length,
          missing: clean.length - urls.length
        })
      )
    }
    return { urls, filenames }
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
    return null
  } finally {
    resolving.value = false
  }
}

/**
 * 在 VaMHub 上按「作者.包名.版本」查询（原版搜索卡）。
 *
 * `download.getInfo` 只认完整包名；勾「搜索最新版本」时把版本段去掉再查，
 * 由主进程取最新一条。查不到时保留空结果并提示，与原版「不在 VaMHub 上托管的包搜不到」一致。
 */
function isValidPackageName(value: string): boolean {
  const parts = value.split('.')
  if (parts.length !== 3 || !parts[0] || !parts[1]) return false
  const version = parts[2]
  return version === 'latest' || /^\d+$/.test(version) || /^min\d+$/.test(version)
}

function persistHubResults(): void {
  try {
    localStorage.setItem(HUB_RESULTS_KEY, JSON.stringify(hubResults.value))
  } catch {
    // 配额满/隐私模式：搜索结果丢失不影响单次下载
  }
}

function loadPersistedHubResults(): HubResult[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(HUB_RESULTS_KEY) ?? '[]') as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is HubResult =>
        Boolean(item) &&
        typeof (item as HubResult).filename === 'string' &&
        typeof (item as HubResult).downloadUrl === 'string'
    )
  } catch {
    return []
  }
}

/**
 * 在 VaMHub 上按「作者.包名.版本」查询（原版搜索卡）。
 *
 * 原版只接受单个完整包名：去掉 `.var`；两段时补 `.latest`；第三段必须是
 * `latest` / 数字 / `minN`；否则提示「包名称格式错误」。命中结果追加到
 * 搜索历史（按文件名去重，最新在前），并持久化。
 */
async function hubSearch(): Promise<void> {
  let keyword = hubKeyword.value.trim()
  if (!keyword) {
    message.warning(t('pages.download.packageNameRequired'))
    return
  }
  keyword = keyword.replace(/\.var$/i, '')
  if (keyword.split('.').length === 2) keyword = `${keyword}.latest`
  if (!isValidPackageName(keyword)) {
    message.error(t('pages.download.packageNameInvalid'))
    return
  }
  const query = hubLatestOnly.value ? `${keyword.split('.').slice(0, 2).join('.')}.latest` : keyword

  hubSearching.value = true
  hubSearched.value = true
  try {
    const infos = await api.download.info([query])
    if (!infos) {
      message.error(t('pages.download.packageInfoFailed'))
      return
    }
    if (infos.length === 0) {
      message.error(t('pages.download.packageNoResult'))
      return
    }
    for (const info of infos) {
      if (!info.downloadUrl || info.downloadUrl === 'null' || info.filename === 'null') continue
      const next: HubResult = {
        filename: info.filename,
        fileSize: info.file_size,
        licenseType: info.licenseType,
        username: info.username,
        downloadUrl: info.downloadUrl
      }
      const existing = hubResults.value.findIndex((item) => item.filename === next.filename)
      if (existing >= 0) hubResults.value.splice(existing, 1)
      hubResults.value.push(next)
    }
    persistHubResults()
    if (hubResults.value.length === 0) message.warning(t('pages.download.hubNoResult'))
  } catch (error) {
    message.error(error instanceof Error ? error.message : t('pages.download.hubLookupFailed'))
  } finally {
    hubSearching.value = false
  }
}

function removeHubResult(item: HubResult): void {
  const index = hubResults.value.findIndex((entry) => entry.filename === item.filename)
  if (index < 0) return
  hubResults.value.splice(index, 1)
  persistHubResults()
}

function clearHubResults(): void {
  hubResults.value = []
  persistHubResults()
  message.success(t('pages.download.clear'))
}

function isPrepared(filename: string): boolean {
  return prepared.value.some((item) => item.filename === filename)
}

/** 原版「添加」：加入右侧准备下载列表；已加入时按钮禁用。 */
function addPrepared(item: HubResult): void {
  if (isPrepared(item.filename)) return
  prepared.value = [...prepared.value, item]
}

/** 原版「全部添加」：把当前搜索结果一次性加入。 */
function addAllPrepared(): void {
  const existing = new Set(prepared.value.map((item) => item.filename))
  const next = hubResults.value.filter((item) => !existing.has(item.filename))
  prepared.value = [...prepared.value, ...next]
}

function removePrepared(filename: string): void {
  prepared.value = prepared.value.filter((item) => item.filename !== filename)
}

/** 原版显示最新搜索在前（内部仍按追加顺序持久化）。 */
const hubResultsView = computed(() => [...hubResults.value].reverse())

/** 原版「下载所选」：打开下载清单，由用户选择内置/浏览器方式。 */
function downloadPrepared(): void {
  if (prepared.value.length === 0) return
  showPreparedModal.value = true
}

async function browserPause(): Promise<void> {
  await api.download.pause().catch(() => undefined)
}

async function browserResume(): Promise<void> {
  await api.download.resume().catch(() => undefined)
}

async function browserSkip(): Promise<void> {
  await api.download.skip().catch(() => undefined)
}

async function browserStop(): Promise<void> {
  await api.download.stop().catch(() => undefined)
  browserState.value = null
}

/** 包依赖下载：打开库内选择器（原版 VarFilesSelectModal / 预设选择弹窗）。 */
function openVarPicker(): void {
  if (!appStore.activeGameRoot) {
    message.warning(t('pages.start.noRoot'))
    return
  }
  showVarPicker.value = true
}

function openPresetPicker(): void {
  if (!appStore.activeGameRoot) {
    message.warning(t('pages.start.noRoot'))
    return
  }
  showPresetPicker.value = true
}

async function onVarPicked(fileNames: string[]): Promise<void> {
  const root = appStore.activeGameRoot
  if (!root) return
  const packages = await queryPackages(root)
  const byName = new Map(packages.map((pkg) => [pkg.fileName, pkg.filePath]))
  packageVarSources.value = fileNames
    .map((name) => byName.get(name))
    .filter((path): path is string => Boolean(path))
  await analyzePackageSources()
}

async function onPresetPicked(paths: string[]): Promise<void> {
  packagePresetSources.value = paths
  await analyzePackageSources()
}

function clearPackageSources(): void {
  analysisToken += 1
  packageVarSources.value = []
  packagePresetSources.value = []
  analysisReferenced.value = 0
  analysisMissing.value = []
  analysisSelected.value = new Set()
  analysisHub.value = new Map()
  analysisLoading.value = false
}

const packageSourcesCount = computed(
  () => packageVarSources.value.length + packagePresetSources.value.length
)

/**
 * 包依赖下载：解析所选包 / 预设的依赖，与库内包求差。
 * 原版「分析将自动开始」即此步；结果在包依赖下载标签内展示。
 */
async function analyzePackageSources(): Promise<void> {
  const direct = directDeps.value
  // 直达清单只消费一次：之后手动「重新分析」回到按来源包解析的口径（原版同样清 direct 标志）
  directDeps.value = null
  const files = [...packageVarSources.value, ...packagePresetSources.value]
  if (!direct && files.length === 0) {
    clearPackageSources()
    return
  }
  const token = ++analysisToken
  analysisLoading.value = true
  analysisHub.value = new Map()
  analysisHubLoaded.value = false
  let sessionId = ''
  try {
    let referenced: Set<string>
    let missing: string[]
    if (direct) {
      // 原版 direct 模式：这批依赖已在扫描时确认缺失，直接进入 Hub 可下载性查询
      referenced = new Set(direct)
      missing = [...referenced].sort((a, b) => a.localeCompare(b))
    } else {
      const begun = await api.capsule.presetDepsBegin(files)
      sessionId = begun?.sessionId ?? ''
      if (!sessionId) {
        message.error(t('pages.download.depsSessionFailed'))
        return
      }
      referenced = new Set<string>()
      for (const file of files) {
        if (token !== analysisToken) return
        try {
          const result = await api.capsule.presetDepsGet(sessionId, file)
          for (const dep of result?.dependencies ?? []) referenced.add(dep)
        } catch {
          // 单个来源解析失败跳过，不中断整批
        }
      }
      if (token !== analysisToken) return
      const installed = new Set(
        (await queryPackages(appStore.activeGameRoot)).map((record) =>
          `${record.creator}.${record.packageName}`.toLowerCase()
        )
      )
      if (token !== analysisToken) return
      missing = [...referenced]
        .filter((name) => !installed.has(dependencyPackageBaseName(name).toLowerCase()))
        .sort((a, b) => a.localeCompare(b))
    }
    analysisReferenced.value = referenced.size
    analysisMissing.value = missing
    analysisSelected.value = new Set(missing)
    if (missing.length === 0) {
      message.success(t('pages.download.depsAllPresent', { n: referenced.size }))
    } else {
      message.warning(t('pages.download.depsFound', { n: missing.length }))
      void resolveAnalysisHub(missing)
    }
  } catch (error) {
    if (token === analysisToken) {
      message.error(error instanceof Error ? error.message : String(error))
    }
  } finally {
    if (sessionId) await api.capsule.presetDepsEnd(sessionId).catch(() => undefined)
    if (token === analysisToken) analysisLoading.value = false
  }
}

/** 缺失依赖的 Hub 可下载性（原版「可下载 / 不在Hub上的包」提示）。 */
async function resolveAnalysisHub(names: string[]): Promise<void> {
  const token = analysisToken
  try {
    const infos = await api.download.info(names)
    if (token !== analysisToken || !infos) return
    const map = new Map<string, HubResult | null>()
    names.forEach((name, index) => {
      const info = infos[index]
      const downloadable =
        info && info.filename !== 'null' && info.downloadUrl && info.downloadUrl !== 'null'
      map.set(
        name,
        downloadable
          ? {
              filename: info.filename,
              fileSize: info.file_size,
              licenseType: info.licenseType,
              username: info.username,
              downloadUrl: info.downloadUrl
            }
          : null
      )
    })
    analysisHub.value = map
  } catch {
    // Hub 不可达时仍可复制/导出缺失清单
  } finally {
    if (token === analysisToken) analysisHubLoaded.value = true
  }
}

const analysisDownloadableCount = computed(
  () => analysisMissing.value.filter((name) => analysisHub.value.get(name)).length
)

function toggleAnalysisDep(name: string, on: boolean): void {
  const next = new Set(analysisSelected.value)
  if (on) next.add(name)
  else next.delete(name)
  analysisSelected.value = next
}

function selectAllAnalysis(on: boolean): void {
  analysisSelected.value = on ? new Set(analysisMissing.value) : new Set()
}

async function copyAnalysisMissing(): Promise<void> {
  const names = [...analysisSelected.value]
  if (names.length === 0) return
  try {
    await navigator.clipboard.writeText(names.join('\n'))
    message.success(t('pages.download.copiedMissing', { n: names.length }))
  } catch {
    message.error(t('pages.download.copyFailed'))
  }
}

async function downloadAnalysisSelected(): Promise<void> {
  const names = [...analysisSelected.value]
  if (names.length === 0) return
  const resolved = await resolveUrls(names)
  if (!resolved) return
  startVarDownload(
    resolved.urls,
    t('pages.download.batchLabel', { n: resolved.urls.length }),
    resolved.filenames
  )
}

function reanalyzePackageSources(): void {
  void analyzePackageSources()
}

/**
 * 检索缺失依赖 →「发送到下载模块」（原版 `handleSendToDownload` 的确认回调）。
 *
 * 原版依次写 store 的 `downloadVarDependencyPackages` / `Direct` / `SourcePackages`
 * 三项，再 `router.push({ name: 'download', query: { tab: 'var' } })`。这里等价地：
 * 来源包文件路径填进「已选包」，去重依赖清单以 direct 模式交给下一次分析，
 * 切换标签后立即分析（原版由 `useVarDependency` 挂载逻辑触发）。
 */
function onMissingSendToDownload(payload: {
  deps: string[]
  sources: { name: string; filepath: string }[]
}): void {
  directDeps.value = [...payload.deps]
  packagePresetSources.value = []
  packageVarSources.value = payload.sources
    .map((item) => item.filepath)
    .filter((filepath): filepath is string => Boolean(filepath))
  activeTab.value = 'var'
  if (route.query.tab !== 'var') {
    void router.replace({ query: { ...route.query, tab: 'var' } })
  }
  void analyzePackageSources()
}

function normalizePathKey(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

const importUnderScan = computed(() => {
  if (!scanPath.value || !importPath.value) return false
  const scan = normalizePathKey(scanPath.value)
  const target = normalizePathKey(importPath.value)
  return target.startsWith(`${scan}/`)
})

function persistImportPaths(): void {
  try {
    localStorage.setItem(IMPORT_SCAN_PATH_KEY, scanPath.value)
    localStorage.setItem(IMPORT_PATH_KEY, importPath.value)
  } catch {
    // 配额满/隐私模式：路径偏好丢失不影响本次导入
  }
}

function sourceName(path: string): string {
  return path.replace(/\\/g, '/').split('/').pop() ?? path
}

/** 选择来源（.var 或预设）：只登记，不复制；预设与包分开展示。 */
async function pickLocalSource(kind: 'var' | 'preset'): Promise<void> {
  try {
    const filters =
      kind === 'var'
        ? [{ name: 'VAR', extensions: ['var'] }]
        : [
            { name: 'Preset', extensions: ['vap', 'json'] },
            { name: 'All', extensions: ['*'] }
          ]
    const picked = await api.path.selectFile(filters)
    if (!picked) return
    const name = sourceName(picked)
    const list = kind === 'var' ? localSources : localPresetSources
    if (!list.value.some((item) => item.path === picked)) {
      list.value = [...list.value, { path: picked, name }]
    }
    await recountLocalDependencies()
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

function removeLocalSource(path: string, kind: 'var' | 'preset'): void {
  const list = kind === 'var' ? localSources : localPresetSources
  list.value = list.value.filter((item) => item.path !== path)
  void recountLocalDependencies()
}

/** 用依赖会话解析所选包 / 预设声明的依赖（原版「所选包的依赖总数」）。 */
async function recountLocalDependencies(): Promise<void> {
  const files = localAllSources.value.map((item) => item.path)
  if (files.length === 0) {
    localDependencyNames.value = []
    return
  }
  let sessionId = ''
  try {
    const begun = await api.capsule.presetDepsBegin(files)
    sessionId = begun?.sessionId ?? ''
    if (!sessionId) return
    const names = new Set<string>()
    for (const file of files) {
      try {
        const result = await api.capsule.presetDepsGet(sessionId, file)
        for (const dep of result?.dependencies ?? []) names.add(dep)
      } catch {
        // 单个来源解析失败跳过
      }
    }
    localDependencyNames.value = [...names].sort()
  } catch {
    localDependencyNames.value = []
  } finally {
    if (sessionId) await api.capsule.presetDepsEnd(sessionId).catch(() => undefined)
  }
}

async function scanLocalPath(path: string): Promise<void> {
  localScanFiles.value = (await api.fs.getAllFiles(path, ['var'])) as string[]
}

async function pickScanPath(): Promise<void> {
  try {
    const picked = await api.path.selectFolder()
    if (!picked) return
    if (importPath.value && normalizePathKey(picked) === normalizePathKey(importPath.value)) {
      message.error(t('pages.download.importSamePath'))
      return
    }
    await scanLocalPath(picked)
    scanPath.value = picked
    persistImportPaths()
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

async function pickImportPath(): Promise<void> {
  try {
    const picked = await api.path.selectFolder()
    if (!picked) return
    if (scanPath.value && normalizePathKey(picked) === normalizePathKey(scanPath.value)) {
      message.error(t('pages.download.importSamePath'))
      return
    }
    importPath.value = picked
    persistImportPaths()
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

/** 原版「开始导入」：先核对匹配结果，确认后才复制。 */
async function openImportConfirm(): Promise<void> {
  if (localAllSources.value.length === 0) {
    message.warning(t('pages.download.importSelectSourceFirst'))
    return
  }
  if (!scanPath.value || !importPath.value) {
    message.warning(t('pages.download.importNeedPaths'))
    return
  }
  importing.value = true
  try {
    await recountLocalDependencies()
    if (localDependencyNames.value.length === 0) {
      message.warning(t('pages.download.importNoDeps'))
      return
    }
    if (localScanFiles.value.length === 0) await scanLocalPath(scanPath.value)
    const matched = matchDependencyFiles(localDependencyNames.value, localScanFiles.value)
    if (matched.length === 0) {
      message.warning(t('pages.download.importNoMatches'))
      return
    }
    const targetDir = importPath.value
    const pairs = await Promise.all(
      matched.map(async (from) => ({
        from,
        to: await api.path.join(targetDir, sourceName(from))
      }))
    )
    const exists = (await api.fs.existsMany(pairs.map((pair) => pair.to))) as boolean[]
    importPairs.value = pairs.map((pair, index) => ({ ...pair, exists: Boolean(exists[index]) }))
    importOverwrite.value = 'skip'
    importPhase.value = 'confirm'
    importResult.value = { copied: 0, skipped: 0, failed: 0 }
    showImportConfirm.value = true
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    importing.value = false
  }
}

function closeImportConfirm(): void {
  if (importing.value) return
  showImportConfirm.value = false
  importPhase.value = 'confirm'
}

async function performImport(): Promise<void> {
  if (importPairs.value.length === 0 || !importPath.value) return
  importing.value = true
  importPhase.value = 'progress'
  importProgress.value = { done: 0, total: importPairs.value.length, current: '' }
  const existing = importPairs.value.filter((pair) => pair.exists).length
  const skipExisting = importOverwrite.value === 'skip'
  const queue = skipExisting
    ? importPairs.value.filter((pair) => !pair.exists)
    : [...importPairs.value]
  let copied = 0
  let failed = 0
  let aborted = false

  try {
    if (queue.length > 0) {
      const result = (await api.fs.copyFiles(queue.map(({ from, to }) => ({ from, to })))) as {
        done: number
        aborted: boolean
        failed: { reason: string }[]
      }
      copied = result.done
      failed = result.failed.length
      aborted = result.aborted === true
    }
    const skipped = skipExisting ? existing : 0
    importResult.value = { copied, skipped, failed }
    importProgress.value = {
      done: importPairs.value.length,
      total: importPairs.value.length,
      current: ''
    }
    if (aborted) {
      message.warning(t('pages.download.importCanceled', { copied, skipped }))
    } else if (copied > 0) {
      message.success(t('pages.download.importDoneCount', { n: copied }))
      await refreshLibraryAfterDownload()
    } else if (skipped > 0) {
      message.info(t('pages.download.importAllSkipped', { n: skipped }))
    } else {
      message.error(t('pages.download.importNothing'))
    }
    importPhase.value = 'done'
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
    importPhase.value = 'done'
  } finally {
    importing.value = false
    importProgress.value = null
  }
}

async function cancelImport(): Promise<void> {
  if (!importing.value || importCancelling.value) return
  importCancelling.value = true
  dialog.warning({
    title: t('pages.download.importCancelTitle'),
    content: t('pages.download.importCancelConfirm'),
    positiveText: t('pages.download.importCancelAction'),
    negativeText: t('pages.download.importContinue'),
    onPositiveClick: async () => {
      await api.fs.copyFilesAbort().catch(() => undefined)
    }
  })
  importCancelling.value = false
}

async function openImportFolder(): Promise<void> {
  if (!importPath.value) return
  await api.path.openFolder(importPath.value).catch(() => undefined)
}

async function restoreImportPaths(): Promise<void> {
  try {
    const savedScan = localStorage.getItem(IMPORT_SCAN_PATH_KEY) ?? ''
    const savedImport = localStorage.getItem(IMPORT_PATH_KEY) ?? ''
    if (savedScan && (await api.fs.exists(savedScan))) {
      await scanLocalPath(savedScan)
      scanPath.value = savedScan
    }
    if (savedImport && (await api.fs.exists(savedImport))) importPath.value = savedImport
  } catch {
    // 路径失效时保持空状态，由用户重新选择
  }
}

onMounted(() => {
  hubResults.value = loadPersistedHubResults()
  if (hubResults.value.length > 0) hubSearched.value = true
  // 扫描范围默认值由 `MissingDepsPanel` 挂载时按「全部库目录」写入（原版 getAll）
  void restoreImportPaths()
  unsubscribers.push(
    api.fs.onTransferProgress((progress) => {
      if (!importing.value || progress.action !== 'copy') return
      importProgress.value = {
        done: progress.done,
        total: progress.total,
        current: progress.current
      }
    }),
    api.download.onFilename((filename) => {
      const row = ensureRow()
      row.fileName = filename
      row.status = 'running'
    }),
    api.download.onProgress((percent) => {
      const row = ensureRow()
      row.percent = percent
      row.status = 'running'
    }),
    api.download.onSpeed((kbps) => {
      ensureRow().speed = kbps * 1024
    }),
    api.download.onEta((seconds) => {
      ensureRow().etaSeconds = seconds
    }),
    api.download.onMessage((text) => {
      // download.message 与 VAR 差异批量共用；差异推送是对象，不能当文案。
      if (typeof text === 'string') progressMessage.value = text
    }),
    api.download.onProgressIndex((done) => {
      processed.value = done
    }),
    api.download.onIndexFailed((failure) => {
      counters.value.failed++
      lastFailure.value = failure.error
    }),
    api.download.onRetrying((info) => {
      lastFailure.value = t('pages.download.retrying', {
        attempt: info.attempt,
        max: info.maxRetries
      })
    }),
    api.download.onSkipped(() => {
      counters.value.skipped++
    }),
    api.download.onFinished(() => {
      activeDownload.value = false
      progressMessage.value = ''
      const row = rows.value[0]
      if (row) {
        row.percent = 100
        row.status = 'done'
      }
      void refreshLibraryAfterDownload()
    }),
    api.download.onBatchDownloaded((progress) => {
      browserState.value = { ...progress, remaining: browserState.value?.remaining ?? 0 }
    }),
    api.download.onCountdownTick((tick) => {
      if (browserState.value) browserState.value.remaining = tick.remaining
    }),
    api.download.onBrowserComplete(() => {
      browserState.value = null
    })
  )
})

// 深链与页面内跳转共用 `?tab=`（原版 `?tab=var|specify|local|missing`）
watch(
  () => route.query.tab,
  (value) => {
    const next = tabFromQuery(value)
    if (next && next !== activeTab.value) activeTab.value = next
  }
)

onUnmounted(() => {
  for (const unsubscribe of unsubscribers) unsubscribe()
  unsubscribers.length = 0
})
</script>

<template>
  <div class="download">
    <PageTitle :title="t('pages.download.title')" />

    <TagTabs v-model:value="activeTab" :items="tabs" class="download__tabs" />

    <!-- ── 包依赖下载：空态 / 分析结果 / 下载队列 ── -->
    <template v-if="activeTab === 'var'">
      <Panel class="download__stage" padded>
        <!-- 原版空态卡里没有计数条：只有队列非空时才显示三个计数 -->
        <template v-if="rows.length > 0">
          <div class="download__counters">
            <div v-for="counter in counterItems" :key="counter.key" class="download__counter">
              <span class="download__counter-label">{{ counter.label }}</span>
              <span class="download__counter-value vt-num">{{ counter.value }}</span>
            </div>
          </div>

          <div class="download__toolbar">
            <span class="download__progress-message">{{ lastFailure || progressMessage }}</span>
            <NButton size="small" :disabled="!activeDownload" @click="cancelDownload">
              {{ t('pages.download.cancelDownload') }}
            </NButton>
          </div>

          <NDataTable
            :columns="columns"
            :data="rows"
            :row-key="(row: DownloadRow) => row.id"
            size="small"
            :bordered="false"
          />
        </template>

        <!-- 分析结果：原版「已选包（用于解析依赖）」+ 缺失清单 -->
        <div v-else-if="packageSourcesCount > 0" class="download__analysis">
          <div class="download__analysis-head">
            <div class="download__analysis-title">
              <h2>{{ t('pages.download.analysisSelectedTitle') }}</h2>
              <p>
                {{
                  t('pages.download.analysisSourceSummary', {
                    vars: packageVarSources.length,
                    presets: packagePresetSources.length
                  })
                }}
              </p>
            </div>
            <div class="download__analysis-actions">
              <NButton size="small" @click="openVarPicker">
                {{ t('pages.download.addVar') }}
              </NButton>
              <NButton size="small" @click="openPresetPicker">
                {{ t('pages.download.addPreset') }}
              </NButton>
              <NButton size="small" :loading="analysisLoading" @click="reanalyzePackageSources">
                {{ t('pages.download.reanalyze') }}
              </NButton>
              <NButton size="small" @click="clearPackageSources">
                {{ t('pages.download.clearSelected') }}
              </NButton>
            </div>
          </div>

          <div v-if="analysisLoading" class="download__analysis-loading">
            <NSpin size="small" />
            <span>{{ t('pages.download.analyzing') }}</span>
          </div>

          <template v-else>
            <div class="download__analysis-summary">
              <span>{{ t('pages.download.analysisDone') }}</span>
              <span class="download__analysis-stat">
                {{ t('pages.download.analysisTotal', { n: analysisReferenced }) }}
              </span>
              <span
                class="download__analysis-stat"
                :class="{ 'download__analysis-stat--warn': analysisMissing.length > 0 }"
              >
                {{ t('pages.download.analysisMissing', { n: analysisMissing.length }) }}
              </span>
              <span v-if="analysisMissing.length > 0" class="download__analysis-stat">
                {{ t('pages.download.analysisDownloadable', { n: analysisDownloadableCount }) }}
              </span>
            </div>

            <div v-if="analysisMissing.length === 0" class="download__analysis-ok">
              <NIcon :size="28"><AppIcon name="leaf" /></NIcon>
              <p>{{ t('pages.download.depsAllPresent', { n: analysisReferenced }) }}</p>
            </div>

            <template v-else>
              <div class="download__analysis-toolbar">
                <NButton size="small" @click="selectAllAnalysis(true)">
                  {{ t('common.selectAll') }}
                </NButton>
                <NButton size="small" @click="selectAllAnalysis(false)">
                  {{ t('pages.download.selectNone') }}
                </NButton>
                <NButton size="small" @click="copyAnalysisMissing">
                  {{ t('pages.download.copyMissing') }}
                </NButton>
                <div class="download__analysis-spacer" />
                <NButton
                  size="small"
                  type="primary"
                  :loading="resolving"
                  :disabled="analysisSelected.size === 0"
                  @click="downloadAnalysisSelected"
                >
                  {{ t('pages.download.startDownloadCount', { n: analysisSelected.size }) }}
                </NButton>
              </div>

              <ul class="download__dep-list">
                <li v-for="name in analysisMissing" :key="name" class="download__dep-row">
                  <NCheckbox
                    :checked="analysisSelected.has(name)"
                    @update:checked="(on: boolean) => toggleAnalysisDep(name, on)"
                  >
                    <span class="download__dep-name">{{ name }}</span>
                  </NCheckbox>
                  <NTag
                    v-if="analysisHubLoaded && !analysisHub.get(name)"
                    size="small"
                    :bordered="false"
                    type="warning"
                  >
                    {{ t('pages.download.notOnHub') }}
                  </NTag>
                </li>
              </ul>
            </template>
          </template>
        </div>

        <!-- 空态：原版大卡片（图标 → 标题 → 说明 → 双按钮 → 检索提示卡） -->
        <div v-else class="download__empty">
          <span class="download__empty-icon">
            <NIcon :size="32"><AppIcon name="download" /></NIcon>
          </span>
          <h2 class="download__empty-title">{{ t('pages.download.emptyTitle') }}</h2>
          <p class="download__empty-hint">{{ t('pages.download.emptyHint') }}</p>
          <div class="download__empty-actions">
            <NButton type="primary" @click="openVarPicker">
              <template #icon
                ><NIcon :size="16"><AppIcon name="cube" /></NIcon
              ></template>
              {{ t('pages.download.addVar') }}
            </NButton>
            <NButton @click="openPresetPicker">
              <template #icon
                ><NIcon :size="16"><AppIcon name="preset" /></NIcon
              ></template>
              {{ t('pages.download.addPreset') }}
            </NButton>
          </div>
          <div class="download__search-hint">
            <NIcon :size="18"><AppIcon name="search" /></NIcon>
            <span class="download__search-hint-text">{{ t('pages.download.unsureHint') }}</span>
            <NButton text type="primary" @click="activeTab = 'missing'">
              {{ t('pages.download.goSearch') }}
            </NButton>
          </div>
        </div>
      </Panel>
    </template>

    <!-- ── 指定包下载（原版左右双栏）：
         左：搜索卡（输入 + 搜索 + 搜索最新版本）/ 结果卡（搜索使用说明 或 结果行）
         右：「准备下载（N）」卡（清空 + 下载所选 + 已选行） ── -->
    <div v-else-if="activeTab === 'specify'" class="download__specified">
      <div class="download__specified-left">
        <Panel class="download__hub-search">
          <div class="download__hub-search-inner">
            <NInputGroup class="download__hub-search-group">
              <NInput
                v-model:value="hubKeyword"
                :placeholder="t('pages.download.hubSearchPlaceholder')"
                :input-props="{ 'aria-label': t('pages.download.hubSearchPlaceholder') }"
                @keyup.enter="hubSearch"
              />
              <NButton
                type="primary"
                class="download__hub-search-btn"
                :loading="hubSearching"
                :disabled="!hubKeyword.trim()"
                @click="hubSearch"
              >
                {{ t('common.search') }}
              </NButton>
            </NInputGroup>
            <NCheckbox v-model:checked="hubLatestOnly">
              {{ t('pages.download.searchLatest') }}
            </NCheckbox>
          </div>
        </Panel>

        <Panel class="download__hub-results" padded>
          <template v-if="hubSearched">
            <div class="download__hub-results-head">
              <span class="download__hub-results-title">
                {{ t('pages.download.searchResults', { n: hubResults.length }) }}
              </span>
              <div class="download__hub-results-actions">
                <NButton size="small" :disabled="hubResults.length === 0" @click="clearHubResults">
                  {{ t('pages.download.clear') }}
                </NButton>
                <NButton size="small" :disabled="hubResults.length === 0" @click="addAllPrepared">
                  {{ t('pages.download.addAll') }}
                </NButton>
              </div>
            </div>

            <NSpin :show="hubSearching">
              <div v-if="hubResults.length > 0" class="download__hub-list">
                <article
                  v-for="item in hubResultsView"
                  :key="item.filename"
                  class="download__hub-row"
                >
                  <div class="download__hub-info">
                    <div class="download__hub-line">
                      <span class="download__hub-label">{{ t('pages.download.rowFilename') }}</span>
                      <span class="download__hub-value">{{ item.filename }}</span>
                    </div>
                    <div class="download__hub-line">
                      <span class="download__hub-label">{{ t('pages.download.rowAuthor') }}</span>
                      <span class="download__hub-value">{{ item.username }}</span>
                    </div>
                    <div class="download__hub-line">
                      <span class="download__hub-label">{{ t('pages.download.rowLicense') }}</span>
                      <span class="download__hub-value">{{ item.licenseType }}</span>
                    </div>
                    <div class="download__hub-line">
                      <span class="download__hub-label">{{ t('pages.download.rowSize') }}</span>
                      <span class="download__hub-value">{{ item.fileSize }}</span>
                    </div>
                  </div>
                  <div class="download__hub-row-actions">
                    <NButton size="small" @click="removeHubResult(item)">
                      {{ t('pages.download.remove') }}
                    </NButton>
                    <NButton
                      size="small"
                      :disabled="isPrepared(item.filename)"
                      @click="addPrepared(item)"
                    >
                      {{
                        isPrepared(item.filename)
                          ? t('pages.download.added')
                          : t('pages.download.add')
                      }}
                    </NButton>
                  </div>
                </article>
              </div>

              <div v-else class="download__hub-empty">
                <p class="download__hub-empty-title">{{ t('pages.download.hubNoResult') }}</p>
              </div>
            </NSpin>
          </template>

          <!-- 未搜索时的使用说明（原版原文结构：标题 + 四条编号说明） -->
          <div v-else class="download__hub-guide">
            <span class="download__hub-guide-icon">
              <NIcon :size="32"><AppIcon name="download" /></NIcon>
            </span>
            <h2 class="download__hub-guide-title">{{ t('pages.download.guideTitle') }}</h2>
            <ol class="download__hub-guide-list">
              <li>{{ t('pages.download.guide1') }}</li>
              <li>{{ t('pages.download.guide2') }}</li>
              <li>{{ t('pages.download.guide3') }}</li>
              <li>{{ t('pages.download.guide4') }}</li>
            </ol>
          </div>
        </Panel>
      </div>

      <!-- 右栏：准备下载 -->
      <Panel class="download__prepared">
        <div class="download__prepared-head">
          <span class="download__prepared-title">
            {{ t('pages.download.preparedTitle', { n: prepared.length }) }}
          </span>
          <div class="download__prepared-actions">
            <NButton :disabled="prepared.length === 0" @click="prepared = []">
              {{ t('pages.download.clear') }}
            </NButton>
            <NButton
              type="primary"
              :disabled="prepared.length === 0 || activeDownload"
              @click="downloadPrepared"
            >
              {{ t('pages.download.downloadSelected') }}
            </NButton>
          </div>
        </div>

        <!-- 浏览器批次只显示进行中的控制条；下载方式在下载清单弹窗内选择（原版语义） -->
        <div v-if="browserState" class="download__prepared-browser">
          <template v-if="browserState">
            <span class="download__browser-note">
              {{
                t('pages.download.browserBatch', {
                  start: browserState.indexStart,
                  end: browserState.indexEnd,
                  total: browserState.total
                })
              }}
            </span>
            <span v-if="browserState.remaining > 0" class="download__browser-note">
              {{ t('pages.download.countdown', { seconds: browserState.remaining }) }}
            </span>
            <NButton size="tiny" secondary @click="browserPause">{{
              t('pages.download.pause')
            }}</NButton>
            <NButton size="tiny" secondary @click="browserResume">{{
              t('pages.download.resume')
            }}</NButton>
            <NButton size="tiny" secondary @click="browserSkip">{{
              t('pages.download.skip')
            }}</NButton>
            <NButton size="tiny" secondary @click="browserStop">{{
              t('pages.download.stop')
            }}</NButton>
          </template>
        </div>

        <div class="download__prepared-body">
          <div v-if="prepared.length > 0" class="download__prepared-list">
            <article v-for="item in prepared" :key="item.filename" class="download__prepared-row">
              <div class="download__prepared-info">
                <div class="download__prepared-name">{{ item.filename }}</div>
                <div class="download__prepared-meta">
                  {{ t('pages.download.rowSize') }}{{ item.fileSize }}
                </div>
              </div>
              <NButton size="small" @click="removePrepared(item.filename)">
                {{ t('pages.download.remove') }}
              </NButton>
            </article>
          </div>
          <p v-else class="download__prepared-empty">
            {{ t('pages.download.preparedEmpty') }}
          </p>
        </div>
      </Panel>

      <DownloadListModal v-model:show="showPreparedModal" :packages="prepared" />
    </div>

    <!-- ── 从本地导入（原版三步编号卡）：
         1️⃣ 来源（添加包 / 从预设选择）→ 2️⃣ 配置扫描（扫描路径 + 依赖总数）
         → 3️⃣ 确认并导入（导入路径 + 开始导入） ── -->
    <div v-else-if="activeTab === 'local'" class="download__local">
      <Panel class="download__step">
        <div class="download__step-head">
          <span class="download__step-title">1️⃣ {{ t('pages.download.step1Title') }}</span>
          <span class="download__step-sub">{{ t('pages.download.step1Sub') }}</span>
        </div>
        <div class="download__step-body">
          <div v-if="localAllSources.length === 0" class="download__step-empty">
            <span class="download__step-empty-icon">
              <NIcon :size="32"><AppIcon name="download" /></NIcon>
            </span>
            <p class="download__step-empty-title">{{ t('pages.download.step1EmptyTitle') }}</p>
            <p class="download__step-empty-hint">{{ t('pages.download.step1EmptyHint') }}</p>
            <div class="download__step-actions">
              <NButton type="primary" @click="pickLocalSource('var')">
                <template #icon
                  ><NIcon :size="18"><AppIcon name="add" /></NIcon
                ></template>
                {{ t('pages.download.addVar') }}
              </NButton>
              <NButton @click="pickLocalSource('preset')">
                <template #icon
                  ><NIcon :size="18"><AppIcon name="add" /></NIcon
                ></template>
                {{ t('pages.download.fromPreset') }}
              </NButton>
            </div>
          </div>

          <template v-else>
            <div class="download__step-actions">
              <NButton type="primary" size="small" @click="pickLocalSource('var')">
                <template #icon
                  ><NIcon :size="15"><AppIcon name="add" /></NIcon
                ></template>
                {{ t('pages.download.addVar') }}
              </NButton>
              <NButton size="small" @click="pickLocalSource('preset')">
                <template #icon
                  ><NIcon :size="15"><AppIcon name="add" /></NIcon
                ></template>
                {{ t('pages.download.fromPreset') }}
              </NButton>
            </div>
            <div v-if="localSources.length > 0" class="download__source-group">
              <h3 class="download__step-h3">{{ t('pages.download.selectedPackages') }}</h3>
              <ul class="download__source-list">
                <li v-for="source in localSources" :key="source.path" class="download__source-row">
                  <span class="download__source-name" :title="source.path">{{ source.name }}</span>
                  <NButton size="tiny" @click="removeLocalSource(source.path, 'var')">
                    {{ t('pages.download.remove') }}
                  </NButton>
                </li>
              </ul>
            </div>
            <div v-if="localPresetSources.length > 0" class="download__source-group">
              <h3 class="download__step-h3">{{ t('pages.download.selectedPresets') }}</h3>
              <ul class="download__source-list">
                <li
                  v-for="source in localPresetSources"
                  :key="source.path"
                  class="download__source-row"
                >
                  <span class="download__source-name" :title="source.path">{{ source.name }}</span>
                  <NButton size="tiny" @click="removeLocalSource(source.path, 'preset')">
                    {{ t('pages.download.remove') }}
                  </NButton>
                </li>
              </ul>
            </div>
          </template>
        </div>
      </Panel>

      <Panel class="download__step">
        <div class="download__step-head">
          <span class="download__step-title">2️⃣ {{ t('pages.download.step2Title') }}</span>
          <span class="download__step-sub">{{ t('pages.download.step2Sub') }}</span>
        </div>
        <div class="download__step-body">
          <h3 class="download__step-h3">{{ t('pages.download.step2H3') }}</h3>
          <p class="download__step-meta">
            {{ t('pages.download.step2Total') }}
            <span class="vt-num">{{ localDependencyTotal }}</span>
          </p>

          <div class="download__path-box">
            <div class="download__path-row">
              <span class="download__path-label">{{ t('pages.download.scanPath') }}</span>
              <NButton size="small" @click="pickScanPath">{{
                t('pages.download.setPath')
              }}</NButton>
            </div>
            <p class="download__path-value" :title="scanPath || undefined">
              {{ scanPath || t('pages.download.pathUnset') }}
            </p>
            <p class="download__path-meta">
              {{ t('pages.download.foundInPath', { n: localScanFound }) }}
            </p>
          </div>

          <p v-if="importUnderScan" class="download__path-warning">
            {{ t('pages.download.importUnderScan') }}
          </p>
          <div class="download__step-usage">
            <p>{{ t('pages.download.step2UsageTitle') }}</p>
            <p>{{ t('pages.download.step2Usage1') }}</p>
            <p>{{ t('pages.download.step2Usage2') }}</p>
            <p>{{ t('pages.download.step2Usage3') }}</p>
          </div>
        </div>
      </Panel>

      <Panel class="download__step">
        <div class="download__step-head">
          <span class="download__step-title">3️⃣ {{ t('pages.download.step3Title') }}</span>
          <span class="download__step-sub">{{ t('pages.download.step3Sub') }}</span>
        </div>
        <div class="download__step-body">
          <div class="download__path-box">
            <div class="download__path-row">
              <span class="download__path-label">{{ t('pages.download.importPath') }}</span>
              <NButton size="small" @click="pickImportPath">{{
                t('pages.download.setPath')
              }}</NButton>
            </div>
            <p class="download__path-value" :title="importPath || undefined">
              {{ importPath || t('pages.download.pathUnset') }}
            </p>
          </div>

          <p class="download__step-deps">
            {{
              t('pages.download.step3Deps', {
                total: localDependencyTotal,
                matched: localMatchedCount
              })
            }}
          </p>

          <div class="download__step-info">
            <NIcon :size="24"><AppIcon name="info" /></NIcon>
            <p>{{ t('pages.download.step3Note') }}</p>
          </div>

          <div class="download__step-actions">
            <NButton
              type="primary"
              :disabled="
                localAllSources.length === 0 || !scanPath || !importPath || localMatchedCount === 0
              "
              :loading="importing && !showImportConfirm"
              @click="openImportConfirm"
            >
              {{ t('pages.download.startImport') }}
            </NButton>
          </div>
        </div>
      </Panel>
    </div>

    <!-- ── 检索缺失依赖（对齐 1.2.2 MissingDependencies：工具条卡 + 结果卡 + 大空态）── -->
    <MissingDepsPanel
      v-else-if="activeTab === 'missing'"
      v-model:roots="scanScopeRoots"
      :active-root="appStore.activeGameRoot"
      @send-to-download="onMissingSendToDownload"
    />

    <!-- 导入核对 / 进度 / 结果（原版确认窗口） -->
    <NModal
      v-model:show="showImportConfirm"
      preset="card"
      :title="
        importPhase === 'confirm'
          ? t('pages.download.importConfirmTitle')
          : importPhase === 'progress'
            ? t('pages.download.importProgressTitle')
            : t('pages.download.importDoneTitle')
      "
      style="width: 560px"
      :mask-closable="false"
      :closable="!importing"
      @update:show="(value: boolean) => !importing && (showImportConfirm = value)"
    >
      <div v-if="importPhase === 'confirm'" class="download__import-confirm">
        <p class="download__step-note">
          {{
            t('pages.download.importConfirmBody', {
              files: importPairs.length,
              existing: importPairs.filter((pair) => pair.exists).length
            })
          }}
        </p>
        <div class="download__import-list">
          <div v-for="pair in importPairs" :key="pair.to" class="download__import-row">
            <span class="download__import-name" :title="pair.from">{{
              sourceName(pair.from)
            }}</span>
            <NTag v-if="pair.exists" size="small" :bordered="false" type="warning">
              {{ t('pages.download.importExisting') }}
            </NTag>
          </div>
        </div>
        <NRadioGroup v-model:value="importOverwrite">
          <NRadio value="skip">{{ t('pages.download.importSkipExisting') }}</NRadio>
          <NRadio value="overwrite">{{ t('pages.download.importOverwrite') }}</NRadio>
        </NRadioGroup>
      </div>

      <div v-else-if="importPhase === 'progress'" class="download__import-progress">
        <NProgress type="line" :percentage="importPercent" :height="8" />
        <p class="download__step-meta">
          {{
            t('pages.download.importProgress', {
              done: importProgress?.done ?? 0,
              total: importProgress?.total ?? importPairs.length
            })
          }}
        </p>
        <p v-if="importProgress?.current" class="download__path-value">
          {{ sourceName(importProgress.current) }}
        </p>
      </div>

      <div v-else class="download__import-done">
        <p class="download__step-note">
          {{
            t('pages.download.importResult', {
              copied: importResult.copied,
              skipped: importResult.skipped,
              failed: importResult.failed
            })
          }}
        </p>
      </div>

      <template #footer>
        <div class="download__tolerance-footer">
          <template v-if="importPhase === 'confirm'">
            <NButton size="small" @click="closeImportConfirm">{{ t('common.cancel') }}</NButton>
            <NButton size="small" type="primary" @click="performImport">
              {{ t('pages.download.importConfirmAction') }}
            </NButton>
          </template>
          <template v-else-if="importPhase === 'progress'">
            <NButton size="small" :loading="importCancelling" @click="cancelImport">
              {{ t('pages.download.importCancel') }}
            </NButton>
          </template>
          <template v-else>
            <NButton size="small" @click="openImportFolder">
              {{ t('pages.download.importOpenFolder') }}
            </NButton>
            <NButton size="small" type="primary" @click="closeImportConfirm">
              {{ t('common.close') }}
            </NButton>
          </template>
        </div>
      </template>
    </NModal>

    <!-- 包依赖下载：库内 VAR / 预设选择器（原版 VarFilesSelectModal 语义） -->
    <VarPickerModal
      v-model:show="showVarPicker"
      :root="appStore.activeGameRoot"
      @confirm="onVarPicked"
    />
    <PresetPickerModal
      v-model:show="showPresetPicker"
      :root="appStore.activeGameRoot"
      @confirm="onPresetPicked"
    />
  </div>
</template>

<style scoped>
.download {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
}

/* Naive 的输入框边框画在 `.n-input__border` 上，默认透明；统一补成实测边框色 */
.download :deep(.n-input .n-input__border) {
  border: 1px solid var(--vt-border);
}

.download__tabs {
  flex: none;
  gap: 36px;
}

.download__tabs :deep(.tag-tabs__item) {
  padding: 10px 0;
  line-height: 1.5;
}

/* 主卡片：原版为大面积 n-card（占满剩余高度） */
.download__stage {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.download__stage > :deep(.panel__body) {
  gap: var(--vt-space-4);
  /* 原版 n-card__content 实测 padding: 12px 16px */
  padding: 12px 16px;
}

/* 队列工具条：进度文案 + 取消 */
.download__toolbar {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
}

.download__progress-message {
  overflow: hidden;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 指定包下载 / 本地导入的输入区 */
.download__form {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
  max-width: 760px;
}

.download__form-hint {
  margin: 0;
  font-size: var(--vt-font-size-base);
  line-height: 1.7;
  color: var(--vt-text-tertiary);
  overflow-wrap: anywhere;
}

.download__form-actions {
  display: flex;
  gap: var(--vt-space-3);
}

.download__browser {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-3);
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

/* 计数条：小 KPI */
.download__counters {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: var(--vt-space-3);
}

.download__counter {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: var(--vt-space-2) var(--vt-space-3);
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.download__counter-label {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.download__counter-value {
  font-size: var(--vt-font-size-3xl);
  font-weight: 650;
  line-height: 1.2;
}

/* 空态：垂直居中，图标 → 标题 24px → 说明 14px 次要 → 双按钮 → 检索胶囊 */
.download__empty {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--vt-space-2);
  min-height: 0;
  text-align: center;
}

.download__empty-icon {
  color: var(--vt-text-tertiary);
}

.download__empty-title {
  margin: 0;
  font-size: 24px;
  font-weight: 400;
  line-height: 1.6;
  color: var(--vt-text-primary);
}

.download__empty-hint {
  max-width: 620px;
  margin: 0;
  font-size: var(--vt-font-size-base);
  line-height: 1.6;
  color: var(--vt-text-tertiary);
}

.download__empty-actions {
  display: flex;
  gap: var(--vt-space-3);
  margin-top: var(--vt-space-4);
}

/* 原版检索提示卡：embedded card（圆角 8、浅底、13px 次要文字 + 主色文字按钮） */
.download__search-hint {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  margin-top: 24px;
  padding: 12px 16px;
  color: var(--vt-text-tertiary);
  background: var(--vt-bg-sunken);
  border: 1px solid var(--vt-divider);
  border-radius: 8px;
}

.download__search-hint-text {
  font-size: 13px;
}

/* 包依赖下载：分析结果（已选包 + 缺失清单） */
.download__analysis {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-4);
  min-height: 0;
}

.download__analysis-head {
  display: flex;
  gap: var(--vt-space-4);
  align-items: flex-start;
  justify-content: space-between;
}

.download__analysis-title h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 500;
}

.download__analysis-title p {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--vt-text-tertiary);
}

.download__analysis-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-2);
  justify-content: flex-end;
}

.download__analysis-loading {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  padding: 32px 0;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-tertiary);
}

.download__analysis-summary {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-4);
  align-items: center;
  padding: 12px 16px;
  font-size: var(--vt-font-size-base);
  background: var(--vt-bg-sunken);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.download__analysis-stat {
  color: var(--vt-text-secondary);
}

.download__analysis-stat--warn {
  color: var(--vt-warning);
}

.download__analysis-ok {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-2);
  align-items: center;
  justify-content: center;
  padding: 48px 0;
  color: var(--vt-text-tertiary);
}

.download__analysis-ok p {
  margin: 0;
  font-size: var(--vt-font-size-base);
}

.download__analysis-toolbar {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
}

.download__analysis-spacer {
  flex: 1;
}

/* 缺失依赖清单：分析结果与详情弹窗共用 */
.download__dep-list {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-1);
}

.download__dep-name {
  overflow: hidden;
  font-family: var(--vt-font-mono);
  font-size: var(--vt-font-size-sm);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ── 指定包下载：原版左右双栏（左 579 / 右 380，gap 16） ── */
.download__specified {
  display: flex;
  flex: 1;
  gap: 16px;
  align-items: flex-start;
  min-height: 0;
  overflow: auto;
}

.download__specified-left {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

/* 搜索卡：60 高，输入框与按钮连体 */
.download__hub-search-inner {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  padding: 12px 16px;
}

.download__hub-search-group {
  width: 306px;
}

.download__hub-search-group :deep(.n-input) {
  width: 250px;
}

.download__hub-search-btn {
  width: 56px;
  padding: 0;
}

/* 结果卡 / 说明卡 */
.download__hub-results {
  min-height: 501px;
}

.download__hub-results-head {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
  padding-bottom: var(--vt-space-3);
}

.download__hub-results-title {
  font-size: var(--vt-font-size-lg);
}

.download__hub-results-actions {
  display: flex;
  gap: var(--vt-space-2);
}

.download__hub-list {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
}

/* 结果行：原版 545×116、内边距 12/16、浅底 + 细边框 */
.download__hub-row {
  display: flex;
  gap: var(--vt-space-3);
  align-items: flex-start;
  justify-content: space-between;
  padding: 12px 16px;
  background: var(--vt-bg-elevated);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.download__hub-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.download__hub-line {
  display: flex;
  gap: 2px;
  font-size: var(--vt-font-size-md);
}

.download__hub-label {
  flex: none;
  color: var(--vt-text-secondary);
}

.download__hub-value {
  font-weight: 400;
  word-break: break-all;
}

.download__hub-row-actions {
  flex: none;
}

.download__hub-empty {
  display: grid;
  place-items: center;
  padding: 120px 0;
}

.download__hub-empty-title {
  margin: 0;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-tertiary);
}

/* 使用说明：居中图标 + 22px 标题 + 四条编号说明（原版 24px 标题、行高 22） */
.download__hub-guide {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: center;
  padding: 0 24px;
  text-align: center;
}

.download__hub-guide-icon {
  color: var(--vt-text-tertiary);
  opacity: 0.5;
}

.download__hub-guide-title {
  margin: 0;
  font-size: 24px;
  font-weight: 400;
}

.download__hub-guide-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: center;
  margin: 0;
  padding: 0;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
  list-style: none;
}

/* 右栏：准备下载（380 宽、580 高） */
.download__prepared {
  flex: none;
  width: 380px;
  min-height: 580px;
}

.download__prepared-head {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
}

.download__prepared-title {
  font-size: var(--vt-font-size-lg);
}

.download__prepared-actions {
  display: flex;
  gap: var(--vt-space-2);
}

.download__prepared-body {
  flex: 1;
  padding: 0 16px 16px;
  overflow: auto;
}

.download__prepared-list {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
}

.download__prepared-row {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px;
  background: var(--vt-bg-elevated);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.download__prepared-info {
  min-width: 0;
}

.download__prepared-name {
  overflow: hidden;
  font-weight: 400;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.download__prepared-meta {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-secondary);
}

.download__prepared-empty {
  margin: 0;
  padding: 24px 0;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-tertiary);
}

.download__prepared-browser {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-2);
  align-items: center;
  padding: 0 16px 12px;
}

.download__browser-note {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

/* ── 从本地导入：三步编号卡 ── */
.download__local {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 16px;
  min-height: 0;
  overflow: auto;
}

.download__step {
  flex: none;
}

.download__step-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 12px 16px 16px;
}

.download__step-title {
  font-size: 16px;
  font-weight: 500;
}

.download__step-sub {
  font-size: 13px;
  font-weight: 500;
  color: var(--vt-text-tertiary);
}

.download__step-body {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3-5);
  padding: 2px 16px 16px;
}

.download__step-h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 500;
}

.download__step-meta {
  display: flex;
  gap: 6px;
  margin: 0;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-secondary);
}

.download__step-note {
  margin: 0;
  font-size: var(--vt-font-size-base);
  line-height: 1.6;
  color: var(--vt-text-secondary);
}

.download__step-actions {
  display: flex;
  gap: var(--vt-space-2);
}

.download__step-empty {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-2);
  align-items: center;
  justify-content: center;
  min-height: 220px;
  padding: 24px;
  text-align: center;
}

.download__step-empty-icon {
  color: var(--vt-text-tertiary);
  opacity: 0.5;
}

.download__step-empty-title {
  margin: 0;
  font-size: 20px;
  line-height: 1.5;
}

.download__step-empty-hint {
  margin: 0;
  max-width: 560px;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-secondary);
}

.download__source-list {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.download__source-row {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  background: var(--vt-bg-elevated);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.download__source-name {
  overflow: hidden;
  font-size: var(--vt-font-size-md);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 路径块：原版 n-card--embedded 941 宽、内边距 12/16 */
.download__path-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 16px;
  background: var(--vt-bg-sunken);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.download__path-row {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
}

.download__path-label {
  font-size: var(--vt-font-size-base);
}

.download__path-value {
  margin: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-base);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.download__path-meta {
  margin: 0;
  font-size: var(--vt-font-size-base);
}

/* 本地导入：来源分组 / 核对弹窗 */
.download__source-group {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
}

.download__step-sep {
  margin: 0 6px;
  color: var(--vt-text-tertiary);
}

.download__step-usage {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-left: 4px;
  font-size: var(--vt-font-size-base);
  line-height: 1.6;
  color: var(--vt-text-tertiary);
}

.download__step-usage p {
  margin: 0;
}

.download__step-deps {
  margin: 0;
  font-size: var(--vt-font-size-base);
  line-height: 1.6;
  color: var(--vt-text-tertiary);
}

.download__step-info {
  display: flex;
  gap: var(--vt-space-2);
  align-items: flex-start;
  color: var(--vt-text-secondary);
}

.download__step-info :deep(.app-icon) {
  flex: none;
  color: var(--vt-text-tertiary);
}

.download__step-info p {
  margin: 0;
  font-size: var(--vt-font-size-base);
  line-height: 1.6;
}

.download__path-warning {
  margin: 0;
  padding: 8px 12px;
  font-size: var(--vt-font-size-md);
  color: var(--vt-warning);
  background: color-mix(in srgb, var(--vt-warning) 10%, transparent);
  border-radius: var(--vt-radius-sm);
}

.download__import-confirm,
.download__import-progress,
.download__import-done {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
}

.download__import-list {
  display: flex;
  flex-direction: column;
  max-height: 260px;
  overflow: auto;
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.download__import-row {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  border-bottom: 1px solid var(--vt-divider);
}

.download__import-row:last-child {
  border-bottom: 0;
}

.download__import-name {
  min-width: 0;
  overflow: hidden;
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
