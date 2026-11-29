<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { NAlert, NButton, NIcon, useMessage } from 'naive-ui'
import type { LibraryVarFile } from '@vamtidy/contracts'
import { calculateLibraryHealth } from '@vamtidy/vam-formats'
import PageTitle from '../../components/common/PageTitle.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import TagTabs from '../../components/common/TagTabs.vue'
import TaskProgress from '../../components/common/TaskProgress.vue'
import Panel from '../../components/common/Panel.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import { useAppStore } from '../../stores/app'
import { useLibraryStore } from '../../stores/library'
import { api } from '../../api'
import { PRESET_CATEGORIES, PRESET_SCAN_DIRS } from '../../utils/preset-dependencies'

/**
 * 数据统计（原版 statistics）。
 *
 * 版面按 1.2.2 实测 DOM 重排（2026-11-29）：
 * - 四个下划线标签：总览概况 / 资源分析 / 评分标注 / 趋势洞察；
 * - 总览概况：一张「概况」卡（3 个 KPI：总资源包数 / 总文件大小 / 预设数量）
 *   + 一张「存储空间分布」卡（目录名称 / 文件数 / 大小 / 占比 / 操作，按
 *   AddonPackages 一级目录递归聚合）；
 * - 资源分析：「作者 TOP 20」「文件大小分布（7 档）」「多版本包 TOP 20」；
 * - 评分标注 / 趋势洞察：数据层尚未实现，明确说明缺什么，不放购买引导。
 *
 * 健康分口径不变（只衡量重复占用，见 D-19），作为「概况」卡的补充指标。
 */

const { t } = useI18n()
const router = useRouter()
const appStore = useAppStore()
const libraryStore = useLibraryStore()
const message = useMessage()

type TabKey = 'overview' | 'resources' | 'ratings' | 'trends'

const activeTab = ref<TabKey>('overview')
const presetCount = ref<number | null>(null)
const hasRoot = computed(() => Boolean(appStore.activeGameRoot))
const hasResult = computed(() => libraryStore.result?.root === appStore.activeGameRoot)
const files = computed<readonly LibraryVarFile[]>(() =>
  hasResult.value ? libraryStore.result?.files ?? [] : []
)
const stats = computed(() =>
  hasResult.value
    ? libraryStore.stats
    : {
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

const tabs = computed(() => [
  { key: 'overview', label: t('pages.dataStatistics.tabs.overview') },
  { key: 'resources', label: t('pages.dataStatistics.tabs.resources') },
  { key: 'ratings', label: t('pages.dataStatistics.tabs.ratings') },
  { key: 'trends', label: t('pages.dataStatistics.tabs.trends') }
])

const kpis = computed(() => [
  {
    key: 'vars',
    label: t('pages.dataStatistics.totalVars'),
    value: `${stats.value.totalVars.toLocaleString()}${t('pages.dataStatistics.unitItem')}`,
    icon: 'cube' as const,
    tone: 'green'
  },
  {
    key: 'size',
    label: t('pages.dataStatistics.totalSize'),
    value: formatBytes(stats.value.totalSize),
    icon: 'folder' as const,
    tone: 'blue'
  },
  {
    key: 'presets',
    label: t('pages.dataStatistics.presets'),
    value: presetCount.value === null ? '—' : `${presetCount.value.toLocaleString()}${t('pages.dataStatistics.unitItem')}`,
    icon: 'preset' as const,
    tone: 'violet'
  }
])

/** 存储空间分布：按 AddonPackages 一级目录递归聚合（原版同口径）。 */
interface DirRow {
  name: string
  path: string
  count: number
  size: number
  ratio: number
}

const addonDir = computed(() =>
  appStore.activeGameRoot
    ? `${appStore.activeGameRoot.replace(/[\\/]+$/, '').replace(/\\/g, '/')}/AddonPackages`
    : ''
)

const dirRows = computed<DirRow[]>(() => {
  const base = addonDir.value
  if (!base) return []
  const total = stats.value.totalSize || 1
  const buckets = new Map<string, { count: number; size: number }>()
  for (const file of files.value) {
    const normalized = file.filePath.replace(/\\/g, '/')
    if (!normalized.startsWith(`${base}/`)) continue
    const rest = normalized.slice(base.length + 1)
    const parts = rest.split('/')
    const key = parts.length > 1 ? parts[0] : ''
    const entry = buckets.get(key) ?? { count: 0, size: 0 }
    entry.count += 1
    entry.size += file.size
    buckets.set(key, entry)
  }
  const rows: DirRow[] = [...buckets.entries()].map(([name, entry]) => ({
    name: name || t('pages.dataStatistics.rootDir'),
    path: name ? `${base}/${name}` : base,
    count: entry.count,
    size: entry.size,
    ratio: (entry.size / total) * 100
  }))
  return rows.sort((a, b) => b.size - a.size)
})

/** 文件大小分布：与原版一致的 7 档区间。 */
const SIZE_RANGES = computed(() => [
  { key: 'lt1', label: '<1MB', max: 1024 * 1024 },
  { key: '1-10', label: '1-10MB', max: 10 * 1024 * 1024 },
  { key: '10-50', label: '10-50MB', max: 50 * 1024 * 1024 },
  { key: '50-100', label: '50-100MB', max: 100 * 1024 * 1024 },
  { key: '100-500', label: '100-500MB', max: 500 * 1024 * 1024 },
  { key: '500-1g', label: '500MB-1GB', max: 1024 * 1024 * 1024 },
  { key: 'gt1g', label: '>1GB', max: Number.POSITIVE_INFINITY }
])

const sizeDistribution = computed(() => {
  const counts = new Map<string, number>(SIZE_RANGES.value.map((range) => [range.key, 0]))
  for (const file of files.value) {
    const range = SIZE_RANGES.value.find((item) => file.size < item.max) ?? SIZE_RANGES.value.at(-1)!
    counts.set(range.key, (counts.get(range.key) ?? 0) + 1)
  }
  const total = files.value.length || 1
  return SIZE_RANGES.value.map((range) => ({
    key: range.key,
    label: range.label,
    count: counts.get(range.key) ?? 0,
    percent: Math.round(((counts.get(range.key) ?? 0) / total) * 100)
  }))
})

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / 1024 ** index).toFixed(index === 0 ? 0 : 2)}${units[index]}`
}

async function countPresets(): Promise<void> {
  const root = appStore.activeGameRoot
  if (!root) {
    presetCount.value = null
    return
  }
  try {
    const groups = await Promise.all(
      PRESET_CATEGORIES.map((category) =>
        Promise.all(
          PRESET_SCAN_DIRS[category].map(async (relative) => {
            const dir = `${root}\\${relative.replace(/\//g, '\\')}`
            const exists = (await api.fs.exists(dir)) as boolean
            if (!exists) return 0
            const list = (await api.fs.getAllFiles(dir, ['.vap', '.json'])) as string[]
            return list.length
          })
        )
      )
    )
    presetCount.value = groups.flat(2).reduce((sum, count) => sum + count, 0)
  } catch {
    presetCount.value = null
  }
}

async function refresh(force = false): Promise<void> {
  if (!appStore.activeGameRoot) return
  try {
    await Promise.all([
      libraryStore.scan(
        appStore.activeGameRoot,
        { includeOldVersions: true, checkDependencies: true },
        force
      ),
      countPresets()
    ])
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

async function openDir(path: string): Promise<void> {
  try {
    await api.path.openFolder(path)
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

onMounted(refresh)
</script>

<template>
  <div class="stats">
    <PageTitle :title="t('pages.dataStatistics.title')">
      <template #actions>
        <NButton size="small" :loading="loading" :disabled="!hasRoot" @click="refresh(true)">
          {{ t('pages.dataStatistics.refresh') }}
        </NButton>
      </template>
    </PageTitle>

    <TagTabs v-model:value="activeTab" :items="tabs" class="stats__tabs" />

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

      <!-- ── 总览概况 ── -->
      <template v-if="activeTab === 'overview'">
        <Panel class="stats__card">
          <div class="stats__card-head">
            <h2 class="stats__card-title">{{ t('pages.dataStatistics.overviewTitle') }}</h2>
          </div>
          <div class="stats__card-body">
            <div class="stats__kpis">
              <div v-for="kpi in kpis" :key="kpi.key" class="stats__kpi">
                <span class="stats__kpi-icon" :class="`stats__kpi-icon--${kpi.tone}`">
                  <NIcon size="20"><AppIcon :name="kpi.icon" /></NIcon>
                </span>
                <div class="stats__kpi-body">
                  <span class="stats__kpi-label">{{ kpi.label }}</span>
                  <span class="stats__kpi-value vt-num">{{ kpi.value }}</span>
                </div>
              </div>
            </div>
            <!-- 健康分与重复占用：原版概况卡只有 3 个 KPI，本仓把 D-19 的
                 健康分口径与「重复占用」并进同一行补充说明，保证口径可见。 -->
            <p class="stats__health-copy">
              <span>{{ t('pages.dataStatistics.health') }}</span>
              <strong class="vt-num">{{ healthScore }}</strong>
              <span class="stats__health-hint">{{ healthHint }}</span>
              <span class="stats__duplicate">
                {{ t('pages.dataStatistics.duplicateWaste') }}
                <strong class="vt-num">{{ formatBytes(stats.duplicateBytes) }}</strong>
              </span>
              <span class="stats__creators">
                {{ t('pages.dataStatistics.creators') }}
                <strong class="vt-num">{{ stats.creatorCount }}</strong>
              </span>
              <span class="stats__note">{{ t('pages.dataStatistics.healthHint') }}</span>
            </p>
          </div>
        </Panel>

        <Panel class="stats__card">
          <div class="stats__card-head">
            <h2 class="stats__card-title">{{ t('pages.dataStatistics.storageTitle') }}</h2>
          </div>
          <div class="stats__card-body stats__card-body--flush">
            <table class="stats__table">
              <thead>
                <tr>
                  <th class="stats__th">{{ t('pages.dataStatistics.colDir') }}</th>
                  <th class="stats__th stats__th--num">{{ t('pages.dataStatistics.colCount') }}</th>
                  <th class="stats__th stats__th--num">{{ t('pages.dataStatistics.colSize') }}</th>
                  <th class="stats__th stats__th--num">{{ t('pages.dataStatistics.colShare') }}</th>
                  <th class="stats__th stats__th--action">{{ t('pages.dataStatistics.colActions') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in dirRows" :key="row.path">
                  <td class="stats__td">
                    <span class="stats__dir-name">{{ row.name }}</span>
                  </td>
                  <td class="stats__td stats__td--num vt-num">{{ row.count }}</td>
                  <td class="stats__td stats__td--num vt-num">{{ formatBytes(row.size) }}</td>
                  <td class="stats__td stats__td--num vt-num">{{ row.ratio.toFixed(1) }}%</td>
                  <td class="stats__td stats__td--action">
                    <NButton
                      quaternary
                      circle
                      size="tiny"
                      :aria-label="t('pages.dataStatistics.openDir')"
                      @click="openDir(row.path)"
                    >
                      <template #icon><NIcon size="15"><AppIcon name="folder" /></NIcon></template>
                    </NButton>
                  </td>
                </tr>
              </tbody>
            </table>
            <p v-if="dirRows.length === 0" class="stats__empty">
              {{ loading ? t('common.loading') : t('pages.dataStatistics.emptyHint') }}
            </p>
          </div>
        </Panel>
      </template>

      <!-- ── 资源分析 ── -->
      <template v-else-if="activeTab === 'resources'">
        <Panel class="stats__card">
          <div class="stats__card-head">
            <h2 class="stats__card-title">{{ t('pages.dataStatistics.creatorRank') }}</h2>
          </div>
          <div class="stats__card-body">
            <div v-if="stats.topCreators.length > 0" class="stats__rank-list">
              <div
                v-for="(creator, index) in stats.topCreators.slice(0, 20)"
                :key="creator.creator"
                class="stats__rank-row"
              >
                <span class="stats__rank-index vt-num">{{ index + 1 }}</span>
                <span class="stats__rank-name" :title="creator.creator">{{ creator.creator }}</span>
                <span class="stats__rank-meta vt-num">{{ creator.count }}</span>
                <span class="stats__rank-meta vt-num">
                  {{ ((creator.size / (stats.totalSize || 1)) * 100).toFixed(1) }}%
                </span>
              </div>
            </div>
            <p v-else class="stats__empty">{{ t('pages.dataStatistics.noCreatorData') }}</p>
          </div>
        </Panel>

        <Panel class="stats__card">
          <div class="stats__card-head">
            <h2 class="stats__card-title">{{ t('pages.dataStatistics.sizeDist') }}</h2>
          </div>
          <div class="stats__card-body">
            <div v-if="stats.totalVars > 0" class="stats__bars">
              <div v-for="item in sizeDistribution" :key="item.key" class="stats__bar-row">
                <span class="stats__bar-label">{{ item.label }}</span>
                <span class="stats__bar-track">
                  <span class="stats__bar-fill" :style="{ width: `${item.percent}%` }"></span>
                </span>
                <span class="stats__bar-value vt-num">{{ item.percent }}%</span>
              </div>
            </div>
            <p v-else class="stats__empty">{{ t('pages.dataStatistics.emptyHint') }}</p>
          </div>
        </Panel>

        <Panel class="stats__card">
          <div class="stats__card-head">
            <h2 class="stats__card-title">{{ t('pages.dataStatistics.versionTop') }}</h2>
          </div>
          <div class="stats__card-body stats__card-body--flush">
            <table class="stats__table">
              <thead>
                <tr>
                  <th class="stats__th stats__th--num">#</th>
                  <th class="stats__th">{{ t('pages.dataStatistics.colPackage') }}</th>
                  <th class="stats__th stats__th--num">{{ t('pages.dataStatistics.colVersions') }}</th>
                  <th class="stats__th stats__th--num">{{ t('pages.dataStatistics.colLatest') }}</th>
                  <th class="stats__th stats__th--num">{{ t('pages.dataStatistics.colTotalSize') }}</th>
                </tr>
              </thead>
              <tbody class="stats__version-list">
                <tr v-for="(group, index) in stats.versionGroups.slice(0, 20)" :key="group.packageName">
                  <td class="stats__td stats__td--num vt-num">{{ index + 1 }}</td>
                  <td class="stats__td">
                    <span class="stats__version-name" :title="group.packageName">{{ group.packageName }}</span>
                  </td>
                  <td class="stats__td stats__td--num vt-num">{{ group.versions.length }}</td>
                  <td class="stats__td stats__td--num vt-num">
                    {{ group.versions[0] }} / {{ group.versions.at(-1) }}
                  </td>
                  <td class="stats__td stats__td--num vt-num">{{ formatBytes(group.size) }}</td>
                </tr>
              </tbody>
            </table>
            <p v-if="stats.versionGroups.length === 0" class="stats__empty">
              {{ t('pages.dataStatistics.emptyHint') }}
            </p>
          </div>
        </Panel>
      </template>

      <!-- ── 评分标注 / 趋势洞察：数据层未实现 ── -->
      <template v-else>
        <Panel class="stats__card">
          <div class="stats__card-head">
            <h2 class="stats__card-title">
              {{ activeTab === 'ratings' ? t('pages.dataStatistics.tabs.ratings') : t('pages.dataStatistics.tabs.trends') }}
            </h2>
          </div>
          <div class="stats__card-body">
            <p class="stats__empty">{{ t('pages.dataStatistics.notReady') }}</p>
            <NButton size="small" secondary @click="router.push('/resources/collection')">
              {{ t('pages.dataStatistics.goCollection') }}
            </NButton>
          </div>
        </Panel>
      </template>
    </div>

    <EmptyState
      v-else
      :description="t('pages.start.noRoot')"
      :hint="t('pages.dataStatistics.emptyHint')"
    >
      <template #action>
        <NButton type="primary" @click="router.push('/resources/libraryDir')">
          {{ t('pages.sweep.goLibrary') }}
        </NButton>
      </template>
    </EmptyState>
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

.stats__tabs {
  flex: none;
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

/* 卡片：原版 n-card（3px 圆角 + 1px 边框）+ 18px 标题条 */
.stats__card {
  flex: none;
}

.stats__card-head {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  /* 原版 n-card-header 实测：padding 19px 24px 20px、无下分隔线 */
  padding: 19px 24px 20px;
}

.stats__card-title {
  margin: 0;
  font-size: 18px;
  font-weight: 500;
  color: var(--vt-text-primary);
}

.stats__card-body {
  /* 原版 n-card__content：左右 24px、底部 20px，顶部由 header 的 20px 承担 */
  padding: 0 24px 20px;
}

.stats__card-body--flush {
  padding: 0 24px 20px;
}

/* 原版 kpi-cards：3 列、gap 12px、卡内 40px 图标 + 标签/数值两行 */
.stats__kpis {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--vt-space-3);
}

.stats__kpi {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  padding: var(--vt-space-2) 0;
}

.stats__kpi-icon {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border-radius: var(--vt-radius-xl);
}

.stats__kpi-icon--green {
  color: var(--vt-success);
  background: rgb(24 160 88 / 20%);
}

.stats__kpi-icon--blue {
  color: var(--vt-info);
  background: rgb(32 128 240 / 20%);
}

.stats__kpi-icon--violet {
  color: #a06cf5;
  background: rgb(138 43 226 / 20%);
}

.stats__kpi-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.stats__kpi-label {
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-tertiary);
}

.stats__kpi-value {
  font-size: var(--vt-font-size-3xl);
  font-weight: 650;
  line-height: 1.2;
}

/* 健康分补充行：沿用原有钩子（统计口径说明必须可见） */
.stats__health-copy {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-2);
  align-items: baseline;
  margin: var(--vt-space-3) 0 0;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.stats__health-copy strong {
  font-size: var(--vt-font-size-lg);
  color: var(--vt-text-primary);
}

.stats__health-hint {
  color: var(--vt-text-secondary);
}

.stats__duplicate,
.stats__creators {
  color: var(--vt-text-secondary);
}

.stats__duplicate strong,
.stats__creators strong {
  margin-left: 4px;
  color: var(--vt-text-primary);
}

.stats__note {
  flex-basis: 100%;
}

/* 表格：原版 n-data-table 深色表头 #26262a、行内 8px 内边距 */
.stats__table {
  width: 100%;
  border-collapse: collapse;
}

.stats__th {
  padding: 8px;
  font-size: var(--vt-font-size-base);
  font-weight: 500;
  color: var(--vt-text-primary);
  text-align: left;
  background: var(--vt-bg-modal);
}

.stats__th--num,
.stats__td--num {
  text-align: right;
}

.stats__th--action,
.stats__td--action {
  width: 60px;
  text-align: center;
}

.stats__td {
  padding: 8px;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-secondary);
  border-bottom: 1px solid var(--vt-divider);
}

.stats__dir-name,
.stats__version-name {
  color: var(--vt-text-primary);
}

.stats__rank-list,
.stats__version-list {
  display: flex;
  flex-direction: column;
}

.stats__rank-row {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  min-height: 28px;
}

.stats__rank-index {
  display: grid;
  flex: none;
  place-items: center;
  width: 22px;
  height: 22px;
  font-size: var(--vt-font-size-sm);
  background: var(--vt-bg-hover);
  border-radius: var(--vt-radius-md);
}

.stats__rank-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-base);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stats__rank-meta {
  flex: none;
  min-width: 56px;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
  text-align: right;
}

/* 类别条：高 7px、圆角 999px、标签列 90px */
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
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-secondary);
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
  flex: 0 0 48px;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
  text-align: right;
}

.stats__empty {
  margin: var(--vt-space-4) 0;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-tertiary);
}

@media (max-width: 1200px) {
  .stats__kpis {
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  }
}
</style>
