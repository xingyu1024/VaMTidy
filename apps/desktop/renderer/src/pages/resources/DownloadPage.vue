<script setup lang="ts">
import { computed, h, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NButton,
  NCheckbox,
  NDataTable,
  NIcon,
  NInput,
  NProgress,
  NSpin,
  NTag,
  useMessage,
  type DataTableColumns
} from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import Panel from '../../components/common/Panel.vue'
import TagTabs from '../../components/common/TagTabs.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import { api, ApiError } from '../../api'
import { queryPackages, queryPresets } from '../../db/repositories'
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
const appStore = useAppStore()

interface DownloadRow {
  id: string
  fileName: string
  percent: number
  speed: number
  etaSeconds: number | null
  status: 'queued' | 'running' | 'done' | 'failed'
}

type TabKey = 'package' | 'specified' | 'local' | 'missing'

const activeTab = ref<TabKey>('package')
const rows = ref<DownloadRow[]>([])
const counters = ref({ total: 0, failed: 0, skipped: 0 })
const processed = ref(0)
const progressMessage = ref('')
const lastFailure = ref('')
const activeDownload = ref(false)
const resolving = ref(false)
const missingDeps = ref<string[]>([])
const scanningDeps = ref(false)
const browserState = ref<{ remaining: number; indexStart: number; indexEnd: number; total: number } | null>(null)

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
const scanPath = ref('')
const importPath = ref('')
const importing = ref(false)
/** 扫描目录下与来源同名的包数（原版「在路径下找到 N 个包」）。 */
const localScanFound = ref(0)
/** 所选来源声明的依赖总数（原版「所选包的依赖总数」）。 */
const localDependencyTotal = ref(0)

/** 检索缺失依赖（原版工具条：开始扫描 / 扫描范围 / 已选 N 个库目录）。 */
const showScanScope = ref(false)
const scanScopeRoots = ref<string[]>([])

const unsubscribers: (() => void)[] = []

const tabs = computed(() => [
  { key: 'package', label: t('pages.download.tabs.package') },
  { key: 'specified', label: t('pages.download.tabs.specified') },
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

function startVarDownload(urls: string[], label: string): void {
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
    .varFiles(urls, targetDir.value)
    .then((result) => {
      processed.value = result.completed + result.failed
      counters.value.failed = result.failed
      counters.value.skipped = result.skipped
      const row = rows.value[0]
      if (row) {
        row.percent = result.failed > 0 ? row.percent : 100
        row.status = result.failed > 0 ? 'failed' : 'done'
      }
      if (result.failed === 0) message.success(t('pages.download.downloadDone', { n: result.completed }))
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

/** Hub 查询 → 拿到下载地址；查不到的包以 `"null"` 占位返回。 */
async function resolveUrls(names: string[]): Promise<string[] | null> {
  const clean = [...new Set(names.map((name) => name.trim()).filter(Boolean))]
  if (clean.length === 0) return []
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
    const urls = infos.map((info) => info.downloadUrl).filter((url) => url && url !== 'null')
    if (urls.length === 0) {
      message.warning(t('pages.download.noResolvedUrls', { n: clean.length }))
      return null
    }
    if (urls.length < clean.length) {
      message.warning(t('pages.download.partialResolved', { found: urls.length, missing: clean.length - urls.length }))
    }
    return urls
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
async function hubSearch(): Promise<void> {
  const keyword = hubKeyword.value.trim()
  if (!keyword) return
  const names = keyword.split(/[\n,;]+/).map((name) => name.trim()).filter(Boolean)
  const query = hubLatestOnly.value
    ? names.map((name) => {
        const parts = name.split('.')
        return parts.length >= 3 ? parts.slice(0, 2).join('.') : name
      })
    : names
  hubSearching.value = true
  hubSearched.value = true
  try {
    const infos = await api.download.info(query)
    hubResults.value = (infos ?? [])
      .filter((info) => info.downloadUrl && info.downloadUrl !== 'null')
      .map((info) => ({
        filename: info.filename,
        fileSize: info.file_size,
        licenseType: info.licenseType,
        username: info.username,
        downloadUrl: info.downloadUrl
      }))
    if (hubResults.value.length === 0) message.warning(t('pages.download.hubNoResult'))
  } catch (error) {
    hubResults.value = []
    message.error(
      error instanceof Error ? error.message : t('pages.download.hubLookupFailed')
    )
  } finally {
    hubSearching.value = false
  }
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

/** 原版「下载所选」：把准备列表的 URL 交给进程内 HTTP 队列。 */
function downloadPrepared(): void {
  const urls = prepared.value.map((item) => item.downloadUrl)
  if (urls.length === 0) return
  startVarDownload(urls, t('pages.download.batchLabel', { n: urls.length }))
}

/** 原版「在浏览器中分批打开」：把准备列表交给外部浏览器批次器。 */
async function browserSpecified(): Promise<void> {
  const urls = prepared.value.map((item) => item.downloadUrl)
  if (urls.length === 0) return
  try {
    const started = await api.download.start({ urls, intervalSeconds: 15, batchSize: 5 })
    message.success(t('pages.download.browserStarted', { n: started.total }))
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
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

async function downloadMissing(): Promise<void> {
  if (missingDeps.value.length === 0) return
  const urls = await resolveUrls(missingDeps.value)
  if (!urls) return
  startVarDownload(urls, t('pages.download.batchLabel', { n: urls.length }))
}

/**
 * 检索缺失依赖（alignment-plan B2）：用户选预设 → 解析引用 → 与库内包求差。
 * 结果可直接交给 Hub 查询并下载。
 */
async function pickPreset(): Promise<void> {
  const root = appStore.activeGameRoot
  if (!root) {
    message.warning(t('pages.start.noRoot'))
    return
  }
  const picked = await api.path.selectFile([
    { name: 'Preset', extensions: ['vap', 'json'] },
    { name: 'All', extensions: ['*'] }
  ])
  if (!picked) return
  await analyzeMissingDeps([picked], root)
}

async function pickVar(): Promise<void> {
  const root = appStore.activeGameRoot
  if (!root) {
    message.warning(t('pages.start.noRoot'))
    return
  }
  const picked = await api.path.selectFile([{ name: 'VAR', extensions: ['var'] }])
  if (!picked) return
  await analyzeMissingDeps([picked], root)
}

async function analyzeMissingDeps(files: string[], root: string): Promise<void> {
  scanningDeps.value = true
  let sessionId = ''
  try {
    const begun = await api.capsule.presetDepsBegin(files)
    sessionId = begun?.sessionId ?? ''
    if (!sessionId) {
      message.error(t('pages.download.depsSessionFailed'))
      return
    }

    const referenced = new Set<string>()
    for (const file of files) {
      try {
        const result = await api.capsule.presetDepsGet(sessionId, file)
        for (const dep of result?.dependencies ?? []) referenced.add(dep)
      } catch {
        // 单个预设解析失败跳过，不中断整批
      }
    }

    const installed = new Set<string>()
    for (const record of await queryPackages(root)) {
      installed.add(`${record.creator}.${record.packageName}`.toLowerCase())
    }

    const missing = [...referenced].filter((name) => !installed.has(name.toLowerCase())).sort()
    missingDeps.value = missing
    if (missing.length === 0) {
      message.success(t('pages.download.depsAllPresent', { n: referenced.size }))
    } else {
      message.warning(t('pages.download.depsFound', { n: missing.length }))
    }
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    if (sessionId) await api.capsule.presetDepsEnd(sessionId).catch(() => undefined)
    scanningDeps.value = false
  }
}

/** 选择来源（.var 或预设）：只登记，不复制。 */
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
    const name = await api.path.basename(picked)
    if (!localSources.value.some((item) => item.path === picked)) {
      localSources.value = [...localSources.value, { path: picked, name }]
    }
    await recountLocalDependencies()
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

function removeLocalSource(path: string): void {
  localSources.value = localSources.value.filter((item) => item.path !== path)
  void recountLocalDependencies()
}

/** 用依赖会话数一遍所选来源声明的依赖数（原版「所选包的依赖总数」）。 */
async function recountLocalDependencies(): Promise<void> {
  if (localSources.value.length === 0) {
    localDependencyTotal.value = 0
    return
  }
  let sessionId = ''
  try {
    const files = localSources.value.map((item) => item.path)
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
    localDependencyTotal.value = names.size
  } catch {
    localDependencyTotal.value = 0
  } finally {
    if (sessionId) await api.capsule.presetDepsEnd(sessionId).catch(() => undefined)
  }
}

async function pickScanPath(): Promise<void> {
  try {
    const picked = await api.path.selectFolder()
    if (!picked) return
    scanPath.value = picked
    // 「在路径下找到 N 个包」：数目录下（含子目录）的 .var 文件
    const files = (await api.fs.getAllFiles(picked, ['var'])) as string[]
    localScanFound.value = files.length
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

async function pickImportPath(): Promise<void> {
  try {
    const picked = await api.path.selectFolder()
    if (picked) importPath.value = picked
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

/** 原版「开始导入」：把来源里能匹配到的依赖从扫描目录复制到导入目录。 */
async function runLocalImport(): Promise<void> {
  if (localSources.value.length === 0 || !importPath.value) return
  importing.value = true
  try {
    // 先在扫描目录里按文件名找匹配的包（原版「在路径下找到」的同一批）
    const pairs: { from: string; to: string }[] = []
    const missing: string[] = []
    if (scanPath.value) {
      const scanned = (await api.fs.getAllFiles(scanPath.value, ['var'])) as string[]
      const byName = new Map(scanned.map((file) => [file.split(/[\\/]/).pop()!.toLowerCase(), file]))
      for (const source of localSources.value) {
        const match = byName.get(source.name.toLowerCase())
        if (!match) {
          missing.push(source.name)
          continue
        }
        const to = await api.path.join(importPath.value, source.name)
        pairs.push({ from: match, to })
      }
    } else {
      // 没设扫描目录：直接把来源本身复制到导入目录
      for (const source of localSources.value) {
        const to = await api.path.join(importPath.value, source.name)
        pairs.push({ from: source.path, to })
      }
    }
    if (pairs.length === 0) {
      message.warning(t('pages.download.importNothing'))
      return
    }
    const result = (await api.fs.copyFiles(pairs)) as {
      done: number
      aborted: boolean
      failed: { reason: string }[]
    }
    if (result.done > 0) {
      message.success(t('pages.download.importDoneCount', { n: result.done }))
      await refreshLibraryAfterDownload()
    } else {
      message.error(result.failed[0]?.reason ?? t('pages.download.importNothing'))
    }
    if (missing.length > 0) missingDeps.value = missing
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    importing.value = false
  }
}

/** 原版「开始扫描」：对扫描范围内的库目录逐个预设比对缺失依赖。 */
async function scanMissingDeps(): Promise<void> {
  const root = appStore.activeGameRoot
  if (!root) {
    message.warning(t('pages.start.noRoot'))
    return
  }
  scanningDeps.value = true
  try {
    const presets = await queryPresets(root)
    const files = presets.slice(0, 200).map((item) => item.filepath)
    if (files.length === 0) {
      message.info(t('pages.download.noPresets'))
      return
    }
    await analyzeMissingDeps(files, root)
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    scanningDeps.value = false
  }
}

async function exportMissing(): Promise<void> {
  if (missingDeps.value.length === 0) return
  try {
    const content = missingDeps.value.join('\n')
    const saved = await api.path.saveTextFile('missing-dependencies.txt', content)
    if (saved) message.success(t('pages.download.depsExported'))
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

onMounted(() => {
  // 默认扫描范围 = 当前活动库根（原版「已选 1 个库目录」）
  if (appStore.activeGameRoot) scanScopeRoots.value = [appStore.activeGameRoot]
  unsubscribers.push(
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
      lastFailure.value = t('pages.download.retrying', { attempt: info.attempt, max: info.maxRetries })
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

onUnmounted(() => {
  for (const unsubscribe of unsubscribers) unsubscribe()
  unsubscribers.length = 0
})
</script>

<template>
  <div class="download">
    <PageTitle :title="t('pages.download.title')" />

    <TagTabs v-model:value="activeTab" :items="tabs" class="download__tabs" />

    <!-- ── 包依赖下载：原版大卡片空态 ── -->
    <template v-if="activeTab === 'package'">
      <Panel class="download__stage" padded>
        <!-- 原版空态卡里没有计数条：只有队列非空时才显示三个计数 -->
        <div v-if="rows.length > 0" class="download__counters">
          <div v-for="counter in counterItems" :key="counter.key" class="download__counter">
            <span class="download__counter-label">{{ counter.label }}</span>
            <span class="download__counter-value vt-num">{{ counter.value }}</span>
          </div>
        </div>

        <div v-if="rows.length > 0" class="download__toolbar">
          <span class="download__progress-message">{{ lastFailure || progressMessage }}</span>
          <NButton size="small" :disabled="!activeDownload" @click="cancelDownload">
            {{ t('pages.download.cancelDownload') }}
          </NButton>
        </div>

        <NDataTable
          v-if="rows.length > 0"
          :columns="columns"
          :data="rows"
          :row-key="(row: DownloadRow) => row.id"
          size="small"
          :bordered="false"
        />

        <div v-else class="download__empty">
          <span class="download__empty-icon">
            <NIcon :size="28"><AppIcon name="download" /></NIcon>
          </span>
          <h2 class="download__empty-title">{{ t('pages.download.emptyTitle') }}</h2>
          <p class="download__empty-hint">{{ t('pages.download.emptyHint') }}</p>
          <div class="download__empty-actions">
            <NButton type="primary" size="large" @click="pickVar">
              <template #icon><NIcon :size="16"><AppIcon name="cube" /></NIcon></template>
              {{ t('pages.download.addVar') }}
            </NButton>
            <NButton size="large" @click="pickPreset">
              <template #icon><NIcon :size="16"><AppIcon name="preset" /></NIcon></template>
              {{ t('pages.download.addPreset') }}
            </NButton>
          </div>
          <button type="button" class="download__search-hint" @click="activeTab = 'missing'">
            <NIcon :size="16"><AppIcon name="search" /></NIcon>
            <span>{{ t('pages.download.unsureHint') }}</span>
            <strong>{{ t('pages.download.goSearch') }}</strong>
          </button>
        </div>
      </Panel>
    </template>

    <!-- ── 指定包下载（原版左右双栏）：
         左：搜索卡（输入 + 搜索 + 搜索最新版本）/ 结果卡（搜索使用说明 或 结果行）
         右：「准备下载（N）」卡（清空 + 下载所选 + 已选行） ── -->
    <div v-else-if="activeTab === 'specified'" class="download__specified">
      <div class="download__specified-left">
        <Panel class="download__hub-search">
          <div class="download__hub-search-inner">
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
                <NButton size="small" :disabled="hubResults.length === 0" @click="hubResults = []">
                  {{ t('pages.download.clear') }}
                </NButton>
                <NButton
                  size="small"
                  :disabled="hubResults.length === 0"
                  @click="addAllPrepared"
                >
                  {{ t('pages.download.addAll') }}
                </NButton>
              </div>
            </div>

            <NSpin :show="hubSearching">
              <div v-if="hubResults.length > 0" class="download__hub-list">
                <article
                  v-for="item in hubResults"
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
                    <NButton
                      size="small"
                      :disabled="isPrepared(item.filename)"
                      @click="addPrepared(item)"
                    >
                      {{ isPrepared(item.filename) ? t('pages.download.added') : t('pages.download.add') }}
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
            <NButton size="small" :disabled="prepared.length === 0" @click="prepared = []">
              {{ t('pages.download.clear') }}
            </NButton>
            <NButton
              size="small"
              type="primary"
              :disabled="prepared.length === 0 || activeDownload"
              @click="downloadPrepared"
            >
              {{ t('pages.download.downloadSelected') }}
            </NButton>
          </div>
        </div>

        <!-- 原版没有这一条：本仓保留「在浏览器中分批打开」的既有能力（D-30） -->
        <div class="download__prepared-browser">
          <NButton
            size="tiny"
            secondary
            :disabled="prepared.length === 0"
            @click="browserSpecified"
          >
            {{ t('pages.download.browserDownload') }}
          </NButton>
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
            <NButton size="tiny" secondary @click="browserPause">{{ t('pages.download.pause') }}</NButton>
            <NButton size="tiny" secondary @click="browserResume">{{ t('pages.download.resume') }}</NButton>
            <NButton size="tiny" secondary @click="browserSkip">{{ t('pages.download.skip') }}</NButton>
            <NButton size="tiny" secondary @click="browserStop">{{ t('pages.download.stop') }}</NButton>
          </template>
        </div>

        <div class="download__prepared-body">
          <div v-if="prepared.length > 0" class="download__prepared-list">
            <article
              v-for="item in prepared"
              :key="item.filename"
              class="download__prepared-row"
            >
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
          <div v-if="localSources.length === 0" class="download__step-empty">
            <span class="download__step-empty-icon">
              <NIcon :size="28"><AppIcon name="download" /></NIcon>
            </span>
            <p class="download__step-empty-title">{{ t('pages.download.step1EmptyTitle') }}</p>
            <p class="download__step-empty-hint">{{ t('pages.download.step1EmptyHint') }}</p>
            <div class="download__step-empty-actions">
              <NButton type="primary" @click="pickLocalSource('var')">
                <template #icon><NIcon :size="15"><AppIcon name="add" /></NIcon></template>
                {{ t('pages.download.addVar') }}
              </NButton>
              <NButton @click="pickLocalSource('preset')">
                <template #icon><NIcon :size="15"><AppIcon name="add" /></NIcon></template>
                {{ t('pages.download.fromPreset') }}
              </NButton>
            </div>
          </div>

          <ul v-else class="download__source-list">
            <li v-for="source in localSources" :key="source.path" class="download__source-row">
              <span class="download__source-name" :title="source.path">{{ source.name }}</span>
              <NButton size="tiny" @click="removeLocalSource(source.path)">
                {{ t('pages.download.remove') }}
              </NButton>
            </li>
          </ul>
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
              <NButton size="small" @click="pickScanPath">{{ t('pages.download.setPath') }}</NButton>
            </div>
            <p class="download__path-value" :title="scanPath || undefined">
              {{ scanPath || t('pages.download.pathUnset') }}
            </p>
            <p class="download__path-meta">
              {{ t('pages.download.foundInPath', { n: localScanFound }) }}
            </p>
          </div>

          <p class="download__step-note">{{ t('pages.download.step2Usage') }}</p>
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
              <NButton size="small" @click="pickImportPath">{{ t('pages.download.setPath') }}</NButton>
            </div>
            <p class="download__path-value" :title="importPath || undefined">
              {{ importPath || t('pages.download.pathUnset') }}
            </p>
          </div>

          <p class="download__step-note">{{ t('pages.download.step3Note') }}</p>

          <div class="download__step-actions">
            <NButton
              type="primary"
              :disabled="localSources.length === 0 || !importPath"
              :loading="importing"
              @click="runLocalImport"
            >
              {{ t('pages.download.startImport') }}
            </NButton>
          </div>
        </div>
      </Panel>
    </div>

    <!-- ── 检索缺失依赖（原版：工具条卡 + 大空态卡）── -->
    <div v-else class="download__missing">
      <Panel class="download__missing-toolbar">
        <div class="download__missing-toolbar-inner">
          <NButton type="primary" :loading="scanningDeps" @click="scanMissingDeps">
            <template #icon><NIcon :size="15"><AppIcon name="search" /></NIcon></template>
            {{ t('pages.download.startScan') }}
          </NButton>
          <NButton @click="showScanScope = true">{{ t('pages.download.scanScope') }}</NButton>
          <span class="download__missing-scope">
            {{ t('pages.download.scopeSelected') }}
            <span class="download__missing-scope-num vt-num">{{ scanScopeRoots.length }}</span>
            {{ t('pages.download.scopeUnit') }}
          </span>
        </div>
      </Panel>

      <Panel class="download__missing-body" padded>
        <div v-if="missingDeps.length > 0" class="download__missing-result">
          <div class="download__missing-head">
            <span class="download__missing-title">
              {{ t('pages.download.depsFoundTitle', { n: missingDeps.length }) }}
            </span>
            <div class="download__missing-actions">
              <NButton size="small" @click="exportMissing">
                {{ t('pages.download.exportMissing') }}
              </NButton>
              <NButton size="small" type="primary" :loading="resolving" @click="downloadMissing">
                {{ t('pages.download.startImport') }}
              </NButton>
            </div>
          </div>
          <ul class="download__dep-list">
            <li v-for="dep in missingDeps" :key="dep" class="download__dep-row">
              <span class="download__dep-name">{{ dep }}</span>
            </li>
          </ul>
        </div>

        <div v-else class="download__missing-empty">
          <span class="download__missing-empty-icon">
            <NIcon :size="32"><AppIcon name="leaf" /></NIcon>
          </span>
          <h2 class="download__missing-empty-title">{{ t('pages.download.missingEmptyTitle') }}</h2>
          <p class="download__missing-empty-hint">{{ t('pages.download.missingEmptyHint') }}</p>
        </div>
      </Panel>
    </div>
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

.download__tabs {
  flex: none;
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
  gap: var(--vt-space-3);
  min-height: 0;
  text-align: center;
}

.download__empty-icon {
  color: var(--vt-text-tertiary);
}

.download__empty-title {
  margin: 0;
  font-size: 24px;
  font-weight: 500;
  color: var(--vt-text-primary);
}

.download__empty-hint {
  max-width: 620px;
  margin: 0;
  font-size: var(--vt-font-size-base);
  line-height: 1.7;
  color: var(--vt-text-tertiary);
}

.download__empty-actions {
  display: flex;
  gap: var(--vt-space-3);
  margin-top: var(--vt-space-2);
}

/* 原版检索胶囊：圆角 16px、灰底、内部「前往检索」为主色链接 */
.download__search-hint {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  margin-top: var(--vt-space-4);
  padding: var(--vt-space-2) var(--vt-space-4);
  font: inherit;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-tertiary);
  cursor: pointer;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-pill);
}

.download__search-hint strong {
  color: var(--vt-primary-text);
  font-weight: 500;
}

.download__search-hint:hover {
  border-color: color-mix(in srgb, var(--vt-primary) 45%, transparent);
}

/* 检索缺失依赖：左检索区 + 右 360px 侧栏 */
.download__missing {
  display: flex;
  flex: 1;
  gap: var(--vt-space-4);
  min-height: 0;
}

.download__search-area {
  flex: 1;
  min-width: 0;
  overflow: auto;
}

/* 依赖侧栏：原版 360px */
.download__deps {
  display: flex;
  flex: none;
  flex-direction: column;
  width: 360px;
  overflow: hidden;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.download__deps-head {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  padding: var(--vt-space-3) var(--vt-space-4);
  border-bottom: 1px solid var(--vt-divider);
}

.download__deps-title {
  font-size: 16px;
  font-weight: 500;
  color: var(--vt-text-primary);
}

.download__deps-count {
  padding: 1px 6px;
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-warning);
  background: color-mix(in srgb, var(--vt-warning) 16%, transparent);
  border-radius: var(--vt-radius-sm);
}

.download__deps-body {
  flex: 1;
  min-height: 0;
  padding: var(--vt-space-3) var(--vt-space-4);
  overflow: auto;
}

.download__dep-list {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-1);
}

/* 原版 dependency-row：名称 + 标签、悬停高亮 */
.download__dep {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  justify-content: space-between;
  padding: var(--vt-space-1) var(--vt-space-2);
  font: inherit;
  color: inherit;
  text-align: left;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: var(--vt-radius-sm);
}

.download__dep:hover {
  background: var(--vt-bg-hover);
}

.download__dep-name {
  overflow: hidden;
  font-family: var(--vt-font-mono);
  font-size: var(--vt-font-size-sm);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.download__dep-tag {
  flex-shrink: 0;
  padding: 0 5px;
  font-size: var(--vt-font-size-xs);
  line-height: 16px;
  color: var(--vt-text-tertiary);
  background: var(--vt-bg-hover);
  border-radius: var(--vt-radius-xs);
}

.download__deps-empty {
  margin: 0;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-tertiary);
}

.download__deps-actions {
  display: flex;
  gap: var(--vt-space-2);
  padding: var(--vt-space-3) var(--vt-space-4);
  border-top: 1px solid var(--vt-divider);
}

@media (max-width: 1200px) {
  .download__deps {
    width: 300px;
  }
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
  gap: var(--vt-space-2);
  align-items: center;
  padding: 12px 16px;
}

.download__hub-search :deep(.n-input) {
  width: 254px;
}

.download__hub-search-btn {
  min-width: 62px;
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
  flex-direction: column;
  gap: var(--vt-space-3);
  align-items: center;
  padding: 120px 24px;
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
  padding: 12px 16px 0;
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
  gap: var(--vt-space-3);
  padding: 12px 16px 16px;
}

.download__step-h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 400;
}

.download__step-meta {
  display: flex;
  gap: 6px;
  margin: 0;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
}

.download__step-note {
  margin: 0;
  font-size: var(--vt-font-size-md);
  line-height: 1.6;
  color: var(--vt-text-secondary);
}

.download__step-actions {
  display: flex;
  gap: var(--vt-space-2);
}

.download__step-empty {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
  align-items: center;
  padding: 40px 24px 48px;
  text-align: center;
}

.download__step-empty-icon {
  color: var(--vt-text-tertiary);
  opacity: 0.5;
}

.download__step-empty-title {
  margin: 0;
  font-size: 22px;
}

.download__step-empty-hint {
  margin: 0;
  max-width: 560px;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
}

.download__step-empty-actions {
  display: flex;
  gap: var(--vt-space-2);
  margin-top: var(--vt-space-2);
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
  gap: 6px;
  padding: 12px 16px;
  background: var(--vt-bg-elevated);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.download__path-row {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
}

.download__path-label {
  font-size: var(--vt-font-size-md);
}

.download__path-value {
  margin: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-md);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.download__path-meta {
  margin: 0;
  font-size: var(--vt-font-size-md);
}

/* ── 检索缺失依赖：工具条 + 大空态 ── */
.download__missing {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 16px;
  min-height: 0;
  overflow: auto;
}

.download__missing-toolbar {
  flex: none;
}

.download__missing-toolbar-inner {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  padding: 12px 16px;
}

.download__missing-scope {
  display: inline-flex;
  gap: 4px;
  align-items: baseline;
  margin-left: var(--vt-space-2);
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
}

.download__missing-scope-num {
  color: var(--vt-primary-text);
}

.download__missing-body {
  flex: 1;
  min-height: 501px;
}

.download__missing-result {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
}

.download__missing-head {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
}

.download__missing-title {
  font-size: var(--vt-font-size-lg);
}

.download__missing-actions {
  display: flex;
  gap: var(--vt-space-2);
}

.download__dep-row {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  padding: 8px 12px;
  font-size: var(--vt-font-size-md);
  background: var(--vt-bg-elevated);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.download__missing-empty {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
  align-items: center;
  padding: 160px 24px;
  text-align: center;
}

.download__missing-empty-icon {
  color: var(--vt-text-tertiary);
  opacity: 0.5;
}

.download__missing-empty-title {
  margin: 0;
  font-size: 24px;
  font-weight: 400;
}

.download__missing-empty-hint {
  margin: 0;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-tertiary);
}
</style>
