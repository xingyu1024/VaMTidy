<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { NAlert, NButton, NIcon, useMessage } from 'naive-ui'
import type { LibrarySizeBucketKey } from '@vamtidy/contracts'
import { calculateLibraryHealth } from '@vamtidy/vam-formats'
import PageTitle from '../../components/common/PageTitle.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import TagTabs from '../../components/common/TagTabs.vue'
import TaskProgress from '../../components/common/TaskProgress.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import { useAppStore } from '../../stores/app'
import { useLibraryStore } from '../../stores/library'

/**
 * 数据统计（原版 statistics，看板型 T3）。
 *
 * 视觉按 1.2.2 实测重做：
 * - KPI 卡：40px 图标容器（圆角 10px）+ 值 23px/650 + tabular-nums；
 * - 下方为下划线标签页（总览 / 评分标注 / 趋势洞察）；
 * - 健康环 126px（conic-gradient 自绘，不引入图表库）；
 * - 类别条 7px、圆角 999px；排行行名次徽章圆角 6px、条圆角 7px + 悬停流光。
 *
 * 原版整页会员制，本仓本地全量开放（D-03），不出现「演示价/了解赞助」等
 * 购买引导；数据不足时只说明「还缺什么数据」，不暗示需要付费。
 */

const { t } = useI18n()
const router = useRouter()
const appStore = useAppStore()
const libraryStore = useLibraryStore()
const message = useMessage()

type TabKey = 'overview' | 'annotations' | 'trends'

const activeTab = ref<TabKey>('overview')
const hasRoot = computed(() => Boolean(appStore.activeGameRoot))
const hasResult = computed(() => libraryStore.result?.root === appStore.activeGameRoot)
const stats = computed(() =>
  hasResult.value ? libraryStore.stats : {
    totalVars: 0,
    totalSize: 0,
    creatorCount: 0,
    duplicateGroups: 0,
    duplicateFiles: 0,
    duplicateBytes: 0,
    multiVersionGroups: 0,
    sizeBuckets: [],
    topCreators: [],
    versionGroups: []
  }
)
const loading = computed(() => libraryStore.scanning)
const progressPercent = computed(() =>
  libraryStore.progress.total
    ? Math.round((libraryStore.progress.done / libraryStore.progress.total) * 100)
    : null
)
const duplicateRatio = computed(() =>
  stats.value.totalSize > 0 ? Math.round((stats.value.duplicateBytes / stats.value.totalSize) * 100) : 0
)
const distribution = computed(() => {
  const max = Math.max(...stats.value.sizeBuckets.map((bucket) => bucket.size), 1)
  return stats.value.sizeBuckets.map((bucket) => ({
    ...bucket,
    percent: Math.round((bucket.size / max) * 100)
  }))
})
const healthScore = computed(() => calculateLibraryHealth(stats.value))
const healthHint = computed(() => {
  if (stats.value.totalVars === 0) return t('pages.dataStatistics.emptyHint')
  return duplicateRatio.value >= 20
    ? t('pages.dataStatistics.healthBad', { n: duplicateRatio.value })
    : t('pages.dataStatistics.healthGood')
})
const scanIssues = computed(() =>
  hasResult.value ? libraryStore.result?.issues.length ?? 0 : 0
)

/** 健康环的 conic-gradient 角度 */
const healthRingStyle = computed(() => ({
  background: `conic-gradient(var(--vt-primary) ${healthScore.value * 3.6}deg, var(--vt-divider) 0deg)`
}))

const tabs = computed(() => [
  { key: 'overview', label: t('pages.dataStatistics.overview') },
  { key: 'annotations', label: t('pages.dataStatistics.annotations') },
  { key: 'trends', label: t('pages.dataStatistics.trends') }
])

const kpis = computed(() => [
  {
    key: 'vars',
    label: t('pages.dataStatistics.totalVars'),
    value: String(stats.value.totalVars),
    icon: 'cube' as const
  },
  {
    key: 'size',
    label: t('pages.dataStatistics.totalSize'),
    value: formatBytes(stats.value.totalSize),
    icon: 'folder' as const
  },
  {
    key: 'creators',
    label: t('pages.dataStatistics.creators'),
    value: String(stats.value.creatorCount),
    icon: 'star' as const
  },
  {
    key: 'duplicates',
    label: t('pages.dataStatistics.duplicateWaste'),
    value: formatBytes(stats.value.duplicateBytes),
    icon: 'sweep' as const
  }
])

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`
}

async function refresh(force = false): Promise<void> {
  if (!appStore.activeGameRoot) return
  try {
    await libraryStore.scan(
      appStore.activeGameRoot,
      { includeOldVersions: true, checkDependencies: true },
      force
    )
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

function sizeBucketLabel(key: LibrarySizeBucketKey): string {
  return t(`pages.dataStatistics.buckets.${key}`)
}

onMounted(refresh)
</script>

<template>
  <div class="stats">
    <PageTitle :title="t('pages.dataStatistics.title')" :subtitle="t('pages.dataStatistics.subtitle')">
      <template #actions>
        <NButton size="small" secondary :loading="loading" :disabled="!hasRoot" @click="refresh(true)">
          {{ t('pages.dataStatistics.refresh') }}
        </NButton>
      </template>
    </PageTitle>

    <div v-if="hasRoot" class="stats__body">
      <TaskProgress
        v-if="loading"
        :percent="progressPercent"
        :done="libraryStore.progress.done"
        :total="libraryStore.progress.total ?? undefined"
        :label="libraryStore.progress.phase === 'hashing' ? t('pages.sweep.hashing') : t('pages.sweep.scanning')"
        :current="libraryStore.progress.current"
        :stop-text="t('pages.sweep.stopScan')"
        class="stats__progress"
        @stop="libraryStore.cancel()"
      />
      <NAlert v-if="scanIssues > 0" type="warning" :bordered="false">
        {{ t('pages.dataStatistics.scanFailed') }}
      </NAlert>

      <!-- KPI 卡：40px 图标圆 + 23px 数值 -->
      <div class="stats__kpis">
        <div v-for="kpi in kpis" :key="kpi.key" class="stats__kpi">
          <span class="stats__kpi-icon">
            <NIcon size="20"><AppIcon :name="kpi.icon" /></NIcon>
          </span>
          <div class="stats__kpi-body">
            <span class="stats__kpi-label">{{ kpi.label }}</span>
            <span class="stats__kpi-value vt-num">{{ kpi.value }}</span>
          </div>
        </div>
      </div>

      <TagTabs v-model:value="activeTab" :items="tabs" class="stats__tabs" />

      <!-- 总览 -->
      <div v-if="activeTab === 'overview'" class="stats__panels">
        <!-- 健康度：环 + 文案 -->
        <section class="stats__panel">
          <header class="stats__panel-head">
            <span class="stats__panel-title">{{ t('pages.dataStatistics.health') }}</span>
          </header>
          <div class="stats__health">
            <div class="stats__ring" :style="healthRingStyle">
              <div class="stats__ring-inner">
                <strong class="vt-num">{{ healthScore }}</strong>
                <span>{{ t('pages.dataStatistics.healthScore') }}</span>
              </div>
            </div>
            <div class="stats__health-copy">
              <span class="stats__health-hint">{{ healthHint }}</span>
              <div class="stats__health-metrics">
                <span>
                  {{ t('pages.dataStatistics.duplicateGroups') }}
                  <strong class="vt-num">{{ stats.duplicateGroups }}</strong>
                </span>
                <span>
                  {{ t('pages.dataStatistics.multiVersionGroups') }}
                  <strong class="vt-num">{{ stats.multiVersionGroups }}</strong>
                </span>
              </div>
              <p class="stats__note">{{ t('pages.dataStatistics.healthHint') }}</p>
            </div>
          </div>
        </section>

        <!-- 文件大小分布 -->
        <section class="stats__panel">
          <header class="stats__panel-head">
            <span class="stats__panel-title">{{ t('pages.dataStatistics.categoryDist') }}</span>
          </header>
          <div v-if="stats.totalVars > 0" class="stats__bars">
            <div v-for="item in distribution" :key="item.key" class="stats__bar-row">
              <span class="stats__bar-label" :title="sizeBucketLabel(item.key)">
                {{ sizeBucketLabel(item.key) }} · {{ item.count }}
              </span>
              <span class="stats__bar-track">
                <span class="stats__bar-fill" :style="{ width: `${item.percent}%` }"></span>
              </span>
              <span class="stats__bar-value vt-num">{{ formatBytes(item.size) }}</span>
            </div>
          </div>
          <p v-else class="stats__empty">{{ t('pages.dataStatistics.emptyHint') }}</p>
        </section>

        <!-- 作者排行 -->
        <section class="stats__panel">
          <header class="stats__panel-head">
            <span class="stats__panel-title">{{ t('pages.dataStatistics.creatorRank') }}</span>
          </header>
          <div v-if="stats.topCreators.length > 0" class="stats__rank-list">
            <div v-for="(creator, index) in stats.topCreators.slice(0, 6)" :key="creator.creator" class="stats__rank-row">
              <span class="stats__rank-index vt-num">{{ index + 1 }}</span>
              <span class="stats__rank-name" :title="creator.creator">{{ creator.creator }}</span>
              <span class="stats__rank-meta vt-num">{{ creator.count }} · {{ formatBytes(creator.size) }}</span>
            </div>
          </div>
          <p v-else class="stats__empty">{{ t('pages.dataStatistics.noCreatorData') }}</p>
        </section>

        <!-- 多版本包 TOP -->
        <section class="stats__panel">
          <header class="stats__panel-head">
            <span class="stats__panel-title">{{ t('pages.dataStatistics.versionTop') }}</span>
          </header>
          <div v-if="stats.versionGroups.length > 0" class="stats__version-list">
            <div v-for="group in stats.versionGroups.slice(0, 6)" :key="group.packageName" class="stats__version-row">
              <span class="stats__version-name" :title="group.packageName">{{ group.packageName }}</span>
              <span class="stats__version-meta vt-num">{{ group.versions.join(' / ') }}</span>
            </div>
          </div>
          <p v-else class="stats__empty">{{ t('pages.dataStatistics.emptyHint') }}</p>
        </section>

        <!-- 重复占用汇总 -->
        <section class="stats__panel stats__panel--wide">
          <header class="stats__panel-head">
            <span class="stats__panel-title">{{ t('pages.dataStatistics.duplicateWaste') }}</span>
          </header>
          <div class="stats__duplicate-summary">
            <strong class="vt-num">{{ formatBytes(stats.duplicateBytes) }}</strong>
            <span>{{ stats.duplicateFiles }} {{ t('pages.dataStatistics.duplicateFiles') }}</span>
            <NButton size="small" secondary @click="router.push('/resources/sweep')">
              {{ t('pages.sweep.sweepNow') }}
            </NButton>
          </div>
        </section>
      </div>

      <!-- 评分标注 / 趋势洞察：数据层未实现，统一说明缺什么 -->
      <div v-else class="stats__panels">
        <section class="stats__panel stats__panel--wide">
          <header class="stats__panel-head">
            <span class="stats__panel-title">
              {{
                activeTab === 'annotations'
                  ? t('pages.dataStatistics.annotations')
                  : t('pages.dataStatistics.trends')
              }}
            </span>
          </header>
          <p class="stats__empty">{{ t('pages.dataStatistics.emptyHint') }}</p>
        </section>
      </div>
    </div>

    <EmptyState
      v-else
      :description="t('pages.start.noRoot')"
      :hint="t('pages.dataStatistics.emptyHint')"
    />
  </div>
</template>

<style scoped>
.stats {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
}

.stats__body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-4);
  min-height: 0;
  overflow: auto;
}

.stats__progress {
  flex: none;
}

/* KPI 网格 */
.stats__kpis {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: var(--vt-space-3);
}

/* 原版 kpi-card：图标 40px 圆角 10px、值 23px/650 */
.stats__kpi {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  padding: var(--vt-space-3) var(--vt-space-4);
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.stats__kpi-icon {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  color: var(--vt-primary-text);
  background: color-mix(in srgb, var(--vt-primary) 13%, transparent);
  border-radius: var(--vt-radius-xl);
}

.stats__kpi-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.stats__kpi-label {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.stats__kpi-value {
  font-size: var(--vt-font-size-3xl);
  font-weight: 650;
  line-height: 1.2;
}

.stats__tabs {
  flex: none;
}

/* 面板网格 */
.stats__panels {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(360px, 1fr));
  gap: var(--vt-space-3);
}

.stats__panel {
  display: flex;
  flex-direction: column;
  min-height: 200px;
  padding: var(--vt-space-4);
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.stats__panel--wide {
  grid-column: 1 / -1;
  min-height: 140px;
}

.stats__panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: var(--vt-space-3);
}

.stats__panel-title {
  font-size: var(--vt-font-size-md);
  font-weight: 600;
  color: var(--vt-text-secondary);
}

/* 健康环：126px、10px 内边距、内层卡片底 */
.stats__health {
  display: flex;
  gap: 22px;
  align-items: center;
}

.stats__ring {
  display: grid;
  flex: none;
  place-items: center;
  width: 126px;
  height: 126px;
  padding: 10px;
  border-radius: 50%;
}

.stats__ring-inner {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  background: var(--vt-bg-card);
  border-radius: 50%;
  box-shadow: inset 0 0 0 1px rgb(128 128 128 / 16%);
}

.stats__ring-inner strong {
  font-size: 30px;
  line-height: 1;
}

.stats__ring-inner span {
  margin-top: 5px;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.stats__health-copy {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-2);
  min-width: 0;
}

.stats__health-hint {
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
}

.stats__note {
  margin: 0;
  font-size: var(--vt-font-size-sm);
  line-height: 1.5;
  color: var(--vt-text-tertiary);
}

.stats__health-metrics {
  display: flex;
  gap: var(--vt-space-3-5);
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.stats__health-metrics strong {
  margin-left: 4px;
  font-size: var(--vt-font-size-lg);
  color: var(--vt-text-secondary);
}

/* 类别条：高 7px、圆角 999px */
.stats__bars {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-2);
}

.stats__bar-row {
  display: flex;
  gap: var(--vt-space-2-5);
  align-items: center;
  min-height: 20px;
}

.stats__bar-label {
  flex: 0 0 90px;
  overflow: hidden;
  font-size: var(--vt-font-size-md);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stats__bar-track {
  flex: 1;
  min-width: 80px;
  height: 7px;
  overflow: hidden;
  background: var(--vt-divider);
  border-radius: var(--vt-radius-round);
}

.stats__bar-fill {
  display: block;
  height: 100%;
  min-width: 6px;
  background: var(--vt-primary);
  border-radius: inherit;
  transition: width 0.4s ease;
}

.stats__bar-value {
  flex: 0 0 auto;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
  text-align: right;
}

.stats__rank-list,
.stats__version-list {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-1);
}

.stats__rank-row,
.stats__version-row {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  min-height: 28px;
}

.stats__rank-index {
  display: grid;
  flex: none;
  place-items: center;
  width: 24px;
  height: 24px;
  font-size: var(--vt-font-size-sm);
  background: var(--vt-bg-hover);
  border-radius: var(--vt-radius-sm);
}

.stats__rank-name,
.stats__version-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-md);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stats__rank-meta,
.stats__version-meta {
  flex: none;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.stats__duplicate-summary {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
}

.stats__duplicate-summary strong {
  font-size: var(--vt-font-size-3xl);
}

.stats__duplicate-summary span {
  flex: 1;
  color: var(--vt-text-tertiary);
}

.stats__empty {
  margin: auto 0;
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-tertiary);
}
</style>
