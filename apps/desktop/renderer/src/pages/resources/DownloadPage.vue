<script setup lang="ts">
import { computed, h, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { NButton, NDataTable, NIcon, NProgress, NTag, useMessage, type DataTableColumns } from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import Panel from '../../components/common/Panel.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import TagTabs from '../../components/common/TagTabs.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import { api } from '../../api'
import { queryPackages } from '../../db/repositories'
import { useAppStore } from '../../stores/app'
import type { DownloadInfo } from '@vamtidy/contracts'

/**
 * 下载（原版 download）。
 *
 * 版面按 1.2.2 实测 DOM 重排（2026-11-29）：
 * - 四个下划线标签：包依赖下载 / 指定包下载 / 从本地导入 / 检索缺失依赖；
 * - 包依赖下载：大卡片空态「从添加包或预设开始」（下载图标 + 说明 +
 *   「添加包 / 添加预设」两个主次按钮 + 「前往检索」胶囊）；
 * - 检索缺失依赖：左检索区 + 右 360px 缺失依赖侧栏（依赖行 + 导出/开始导入）。
 *
 * 下载管线尚未实现：队列为空时明确说明，不伪造进度；分析入口保持禁用态
 * 并给出原因（不出现任何付费/赞助提示，D-09）。
 */

const { t } = useI18n()
const router = useRouter()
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
const info = ref<DownloadInfo | null>(null)
const rows = ref<DownloadRow[]>([])
const missingDeps = ref<string[]>([])
/** 检索缺失依赖的进度（用户选中若干预设后逐个解析）。 */
const scanningDeps = ref(false)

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

const counters = computed(() => [
  { key: 'queued', label: t('pages.download.queued'), value: info.value?.total ?? 0 },
  { key: 'finished', label: t('pages.download.finished'), value: info.value?.completed ?? 0 },
  { key: 'failed', label: t('pages.download.failed'), value: info.value?.failed ?? 0 }
])

/**
 * 检索缺失依赖（alignment-plan B2）。
 *
 * 回归：这个标签有完整 UI，但 `missingDeps` 永远是空数组，`pickVar` 只弹
 * 「未实现」。现在真的算：
 *
 * 1. 用户选一个或多个预设（`.vap` / 场景 `.json`）；
 * 2. 走既有 `capsule.presetDepsBegin/Get` 解析出这些预设引用的包名；
 * 3. 与 `PackageDatabase` 里已入库的 `creator.packageName` 求差；
 * 4. 差集即是缺失依赖。
 *
 * **不需要新增通道**，全部是既有能力接线。
 */
async function pickPreset(): Promise<void> {
  const root = appStore.activeGameRoot
  if (!root) {
    message.warning(t('pages.start.noRoot'))
    return
  }
  // 单选：`path.selectFiles` 不在契约内，另开通道会动 182 基线与守卫。
  // 缺失依赖检索一次一个预设已够用；批量可选走「指定包下载」标签。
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

/** 解析给定预设引用的包，与库内已有包求差，结果写进 `missingDeps`。 */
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

    // 库内已有：`creator.packageName`（不含版本号，任一版本即算满足）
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

/** 导出缺失清单为文本（每行一个包名），供用户拿去找包。 */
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

onMounted(async () => {
  try {
    info.value = (await api.download.info()) as DownloadInfo
  } catch {
    info.value = null
  }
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
          <div v-for="counter in counters" :key="counter.key" class="download__counter">
            <span class="download__counter-label">{{ counter.label }}</span>
            <span class="download__counter-value vt-num">{{ counter.value }}</span>
          </div>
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

    <!-- ── 指定包下载 / 从本地导入：真实入口未实现，说明清楚 ── -->
    <Panel v-else-if="activeTab !== 'missing'" class="download__stage" padded>
      <EmptyState
        :description="t('pages.download.notReady')"
        :hint="t('pages.download.notReadyHint')"
      >
        <template #action>
          <NButton secondary @click="router.push('/launch/hub')">
            {{ t('pages.download.openHub') }}
          </NButton>
        </template>
      </EmptyState>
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
          <NButton size="small" :disabled="missingDeps.length === 0">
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
