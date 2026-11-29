<script setup lang="ts">
import { computed, h, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NButton,
  NDataTable,
  NProgress,
  NTag,
  type DataTableColumns
} from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import Panel from '../../components/common/Panel.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import { api } from '../../api'
import type { DownloadInfo } from '@vamtidy/contracts'

/**
 * 下载管理（原版 download）。
 *
 * 右侧「缺失依赖」面板是原版依赖解析能力的落点；入口位置与文案保持一致，
 * 从原版迁过来的用户不会找不到。但本仓**不出现任何付费/赞助提示**：
 * 依赖解析本地可做，没有购买理由。
 *
 * 视觉按 1.2.2 实测对齐：队列区为卡片容器（圆角 4px），依赖行沿用
 * dependency-row（名称 + 标签、可点），面板宽度 360px。
 *
 * 下载管线与依赖解析尚未实现，队列与缺失列表均为空，用 EmptyState 说明。
 */

const { t } = useI18n()

interface DownloadRow {
  id: string
  fileName: string
  percent: number
  speed: number
  etaSeconds: number | null
  status: 'queued' | 'running' | 'done' | 'failed'
}

const info = ref<DownloadInfo | null>(null)
const rows = ref<DownloadRow[]>([])
const missingDeps = ref<string[]>([])
const depsCollapsed = ref(false)

const statusLabel: Record<DownloadRow['status'], string> = {
  queued: 'queued',
  running: 'running',
  done: 'finished',
  failed: 'failed'
}

function formatSpeed(bytesPerSec: number): string {
  if (!bytesPerSec) return '—'
  const mb = bytesPerSec / 1024 / 1024
  return mb >= 1 ? `${mb.toFixed(1)} MB/s` : `${(bytesPerSec / 1024).toFixed(0)} KB/s`
}

function formatEta(seconds: number | null): string {
  if (seconds === null) return '—'
  if (seconds < 60) return `${Math.round(seconds)}s`
  const m = Math.floor(seconds / 60)
  const s = Math.round(seconds % 60)
  return `${m}m ${s}s`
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
      h(NTag, { size: 'small', bordered: false }, { default: () => statusLabel[row.status] })
  }
])

const counters = computed(() => [
  { key: 'queued', label: t('pages.download.queued'), value: info.value?.total ?? 0 },
  { key: 'finished', label: t('pages.download.finished'), value: info.value?.completed ?? 0 },
  { key: 'failed', label: t('pages.download.failed'), value: info.value?.failed ?? 0 }
])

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
    <PageTitle :title="t('pages.download.title')" :subtitle="t('pages.download.subtitle')">
      <template #actions>
        <NButton size="small" secondary @click="depsCollapsed = !depsCollapsed">
          {{ t('pages.download.depsPanel') }}
        </NButton>
        <NButton size="small" type="primary">{{ t('pages.download.importVar') }}</NButton>
      </template>
    </PageTitle>

    <div class="download__main" :class="{ 'download__main--collapsed': depsCollapsed }">
      <section class="download__list">
        <!-- 计数条 -->
        <div class="download__counters">
          <div v-for="counter in counters" :key="counter.key" class="download__counter">
            <span class="download__counter-label">{{ counter.label }}</span>
            <span class="download__counter-value vt-num">{{ counter.value }}</span>
          </div>
        </div>

        <Panel class="download__queue" padded>
          <NDataTable
            v-if="rows.length > 0"
            :columns="columns"
            :data="rows"
            :row-key="(row: DownloadRow) => row.id"
            size="small"
            :bordered="false"
          />

          <EmptyState
            v-else
            :description="t('pages.download.noQueue')"
            :hint="t('pages.download.notReady')"
          >
            <template #action>
              <NButton type="primary">{{ t('pages.download.importVar') }}</NButton>
            </template>
          </EmptyState>
        </Panel>
      </section>

      <!-- 缺失依赖侧栏：原版依赖解析能力的落点（360px） -->
      <aside v-show="!depsCollapsed" class="download__deps">
        <header class="download__deps-head">
          <span class="download__deps-title">{{ t('pages.download.depsPanel') }}</span>
          <span v-if="missingDeps.length > 0" class="download__deps-count vt-num">
            {{ missingDeps.length }}
          </span>
        </header>

        <div class="download__deps-body">
          <!-- 依赖行：名称 + 标签、可点（原版 dependency-row） -->
          <div v-if="missingDeps.length > 0" class="download__dep-list">
            <button
              v-for="dep in missingDeps"
              :key="dep"
              type="button"
              class="download__dep"
            >
              <span class="download__dep-name">{{ dep }}</span>
              <span class="download__dep-tag">VAR</span>
            </button>
          </div>
          <p v-else class="download__deps-empty">
            {{ t('pages.download.depsEmpty') }}
          </p>
          <p class="download__deps-hint">{{ t('pages.download.depsEmptyHint') }}</p>
        </div>

        <footer class="download__deps-actions">
          <NButton size="small" secondary :disabled="missingDeps.length === 0">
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

.download__main {
  display: flex;
  flex: 1;
  gap: var(--vt-space-4);
  min-height: 0;
}

.download__main--collapsed .download__deps {
  display: none;
}

.download__list {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-4);
  min-width: 0;
  min-height: 0;
}

/* 计数条：小 KPI（与原版 kpi 风格一致但更紧凑） */
.download__counters {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: var(--vt-space-3);
}

.download__counter {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: var(--vt-space-3) var(--vt-space-4);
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

.download__queue {
  flex: 1;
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
  font-size: var(--vt-font-size-md);
  font-weight: 600;
  color: var(--vt-text-secondary);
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
  margin-bottom: var(--vt-space-3);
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
  margin: 0 0 var(--vt-space-1);
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
}

.download__deps-hint {
  margin: 0;
  font-size: var(--vt-font-size-sm);
  line-height: 1.5;
  color: var(--vt-text-tertiary);
}

.download__deps-actions {
  display: flex;
  gap: var(--vt-space-2);
  padding: var(--vt-space-3) var(--vt-space-4);
  border-top: 1px solid var(--vt-divider);
}
</style>
