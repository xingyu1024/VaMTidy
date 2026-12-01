<script setup lang="ts">
import { computed, h, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NDataTable, NIcon, NInput, NProgress, NTag, useMessage, type DataTableColumns } from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import Panel from '../../components/common/Panel.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import TagTabs from '../../components/common/TagTabs.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import { api, ApiError } from '../../api'
import { queryPackages } from '../../db/repositories'
import { syncLibraryOnce } from '../../db/library-sync'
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
const specifiedNames = ref('')
const resolving = ref(false)
const missingDeps = ref<string[]>([])
const scanningDeps = ref(false)
const browserState = ref<{ remaining: number; indexStart: number; indexEnd: number; total: number } | null>(null)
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
    await syncLibraryOnce(root, { force: true })
    await appStore.refreshDatabaseCount()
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

function parseNames(input: string): string[] {
  return input.split(/[\n,;]+/).map((name) => name.trim()).filter(Boolean)
}

async function downloadSpecified(): Promise<void> {
  const urls = await resolveUrls(parseNames(specifiedNames.value))
  if (!urls) return
  startVarDownload(urls, t('pages.download.batchLabel', { n: urls.length }))
}

async function browserSpecified(): Promise<void> {
  const urls = await resolveUrls(parseNames(specifiedNames.value))
  if (!urls) return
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

/** 本地导入：选一个 .var 复制到活动库根的 AddonPackages，再同步索引。 */
async function importLocal(): Promise<void> {
  if (!targetDir.value) {
    message.warning(t('pages.start.noRoot'))
    return
  }
  try {
    const picked = await api.path.selectFile([{ name: 'VAR', extensions: ['var'] }])
    if (!picked) return
    const name = await api.path.basename(picked)
    const target = await api.path.join(targetDir.value, name)
    const result = (await api.fs.copyFiles([{ from: picked, to: target }])) as {
      done: number
      aborted: boolean
      failed: { reason: string }[]
    }
    if (result.done > 0) {
      message.success(t('pages.download.importDone', { name }))
      await refreshLibraryAfterDownload()
    } else {
      message.error(result.failed[0]?.reason ?? t('pages.download.importFailed'))
    }
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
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

    <!-- ── 指定包下载：输入包名 → Hub 查地址 → 进程内队列 / 浏览器分批 ── -->
    <Panel v-else-if="activeTab === 'specified'" class="download__stage" padded>
      <div class="download__form">
        <p class="download__form-hint">
          {{ t('pages.download.specifiedHint', { dir: targetDir }) }}
        </p>
        <NInput
          v-model:value="specifiedNames"
          type="textarea"
          :rows="6"
          :placeholder="t('pages.download.packageNamesPlaceholder')"
        />
        <div class="download__form-actions">
          <NButton
            type="primary"
            :loading="resolving"
            :disabled="!specifiedNames.trim()"
            @click="downloadSpecified"
          >
            {{ t('pages.download.resolveAndDownload') }}
          </NButton>
          <NButton
            secondary
            :loading="resolving"
            :disabled="!specifiedNames.trim()"
            @click="browserSpecified"
          >
            {{ t('pages.download.browserDownload') }}
          </NButton>
        </div>
        <div v-if="browserState" class="download__browser">
          <span>
            {{
              t('pages.download.browserBatch', {
                start: browserState.indexStart,
                end: browserState.indexEnd,
                total: browserState.total
              })
            }}
          </span>
          <span v-if="browserState.remaining > 0">
            {{ t('pages.download.countdown', { seconds: browserState.remaining }) }}
          </span>
          <NButton size="tiny" secondary @click="browserPause">
            {{ t('pages.download.pause') }}
          </NButton>
          <NButton size="tiny" secondary @click="browserResume">
            {{ t('pages.download.resume') }}
          </NButton>
          <NButton size="tiny" secondary @click="browserSkip">
            {{ t('pages.download.skip') }}
          </NButton>
          <NButton size="tiny" secondary @click="browserStop">
            {{ t('pages.download.stop') }}
          </NButton>
        </div>
      </div>
    </Panel>

    <!-- ── 从本地导入：复制 .var 到 AddonPackages 后同步索引 ── -->
    <Panel v-else-if="activeTab === 'local'" class="download__stage" padded>
      <div class="download__form">
        <p class="download__form-hint">{{ t('pages.download.localHint', { dir: targetDir }) }}</p>
        <div class="download__form-actions">
          <NButton type="primary" @click="importLocal">{{ t('pages.download.importVar') }}</NButton>
          <NButton secondary @click="pickVar">{{ t('pages.download.addVar') }}</NButton>
        </div>
      </div>
    </Panel>

    <!-- ── 检索缺失依赖：左检索区 + 右缺失侧栏 ── -->
    <div v-else class="download__missing">
      <Panel class="download__search-area" padded>
        <EmptyState
          :description="t('pages.download.depsEmpty')"
          :hint="t('pages.download.depsEmptyHint')"
        >
          <template #action>
            <NButton secondary :loading="scanningDeps" @click="pickPreset">
              {{ t('pages.download.addPreset') }}
            </NButton>
          </template>
        </EmptyState>
      </Panel>

      <aside class="download__deps">
        <header class="download__deps-head">
          <span class="download__deps-title">{{ t('pages.download.depsPanel') }}</span>
          <span v-if="missingDeps.length > 0" class="download__deps-count vt-num">
            {{ missingDeps.length }}
          </span>
        </header>

        <div class="download__deps-body">
          <div v-if="missingDeps.length > 0" class="download__dep-list">
            <button v-for="dep in missingDeps" :key="dep" type="button" class="download__dep">
              <span class="download__dep-name">{{ dep }}</span>
              <span class="download__dep-tag">VAR</span>
            </button>
          </div>
          <p v-else class="download__deps-empty">{{ t('pages.download.depsEmpty') }}</p>
        </div>

        <footer class="download__deps-actions">
          <NButton size="small" :disabled="missingDeps.length === 0" @click="exportMissing">
            {{ t('pages.download.exportMissing') }}
          </NButton>
          <NButton
            size="small"
            :loading="resolving"
            :disabled="missingDeps.length === 0"
            @click="downloadMissing"
          >
            {{ t('pages.download.startImport') }}
          </NButton>
        </footer>
      </aside>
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
</style>
