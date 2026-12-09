<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { NAlert, NButton, NIcon, NRate, useMessage } from 'naive-ui'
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
import { formatBytes as formatBytesExact } from '../../utils/format'
import { joinRoot } from '../../utils/path'
import {
  loadLibrarySnapshots,
  loadVarRatings,
  saveVarRating,
  type VarRatingEntry
} from '../../db/repositories'
import type { LibrarySnapshotRow } from '../../db/schema'

/** 统计页沿用 2 位小数、无空格、到 TB 的显示（S1 合并时保留差异）。 */
function formatBytes(bytes: number): string {
  return formatBytesExact(bytes, { digits: 2, space: false, maxUnit: 4 })
}

/**
 * 数据统计（原版 statistics）。
 *
 * 版面按 1.2.2 实测 DOM 重排（2026-11-29）：
 * - 四个下划线标签：总览概况 / 资源分析 / 评分标注 / 趋势洞察；
 * - 总览概况：一张「概况」卡（3 个 KPI：总资源包数 / 总文件大小 / 预设数量）
 *   + 一张「存储空间分布」卡（目录名称 / 文件数 / 大小 / 占比 / 操作，按
 *   AddonPackages 一级目录递归聚合）；
 * - 资源分析：「作者 TOP 20」「文件大小分布（7 档）」「多版本包 TOP 20」；
 * - 评分标注：星级写 `varAnnotationTable`，按包名筛选；
 * - 趋势洞察：扫描完成写 `StatisticsDatabase` 快照（内容不变不重复写），
 *   画总量 / 重复占用折线并给出与上次的差值。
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

// ── 评分标注（B5） ────────────────────────────────────────────────
const ratings = ref<VarRatingEntry[]>([])
const ratingsLoading = ref(false)
const ratingSearch = ref('')

/** 评分表：按包名筛选 + 显示星级。数据只在进入标签时读一次。 */
const filteredRatings = computed(() => {
  const keyword = ratingSearch.value.trim().toLowerCase()
  if (!keyword) return ratings.value
  return ratings.value.filter((row) => row.filename.toLowerCase().includes(keyword))
})

const ratingAverage = computed(() => {
  if (ratings.value.length === 0) return 0
  return ratings.value.reduce((sum, row) => sum + row.rating, 0) / ratings.value.length
})

const ratingDistribution = computed(() => {
  const buckets = [0, 0, 0, 0, 0]
  for (const row of ratings.value) buckets[row.rating - 1] += 1
  return buckets.map((count, index) => ({ stars: index + 1, count }))
})

async function loadRatings(): Promise<void> {
  ratingsLoading.value = true
  try {
    ratings.value = await loadVarRatings()
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    ratingsLoading.value = false
  }
}

async function setRating(filename: string, rating: number): Promise<void> {
  try {
    await saveVarRating(filename, rating)
    await loadRatings()
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

// ── 趋势洞察（B5） ────────────────────────────────────────────────
const snapshots = ref<LibrarySnapshotRow[]>([])
const snapshotsLoading = ref(false)

async function loadTrends(): Promise<void> {
  const root = appStore.activeGameRoot
  if (!root) {
    snapshots.value = []
    return
  }
  snapshotsLoading.value = true
  try {
    snapshots.value = await loadLibrarySnapshots(root, 30)
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    snapshotsLoading.value = false
  }
}

/**
 * 趋势图的纵向范围。用快照自身的最小/最大值撑开，但**留 5% 边距**，
 * 否则「体积几乎没变」时两点会贴在边框上看不出是上升还是下降。
 */
const trendRange = computed(() => {
  const values = snapshots.value.flatMap((row) => [row.bytes, row.duplicateBytes])
  if (values.length === 0) return { min: 0, max: 1 }
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min || Math.max(1, max * 0.02)
  return { min: Math.max(0, min - span * 0.05), max: max + span * 0.05 }
})

/** 把字节值映射成 SVG 折线坐标（viewBox 0..100 × 0..40）。 */
function trendPoints(key: 'bytes' | 'duplicateBytes'): string {
  const rows = snapshots.value
  if (rows.length === 0) return ''
  const { min, max } = trendRange.value
  const span = max - min || 1
  const step = rows.length > 1 ? 100 / (rows.length - 1) : 0
  return rows
    .map((row, index) => {
      const x = rows.length === 1 ? 50 : index * step
      const y = 40 - ((row[key] - min) / span) * 40
      return `${x.toFixed(2)},${y.toFixed(2)}`
    })
    .join(' ')
}

const trendDelta = computed(() => {
  const rows = snapshots.value
  if (rows.length < 2) return null
  const first = rows[0]
  const last = rows[rows.length - 1]
  return {
    total: last.total - first.total,
    bytes: last.bytes - first.bytes,
    duplicateBytes: last.duplicateBytes - first.duplicateBytes
  }
})

watch(activeTab, (tab) => {
  if (tab === 'ratings' && ratings.value.length === 0 && !ratingsLoading.value) void loadRatings()
  if (tab === 'trends' && snapshots.value.length === 0 && !snapshotsLoading.value) void loadTrends()
})
const presetCount = ref<number | null>(null)
const hasRoot = computed(() => Boolean(appStore.activeGameRoot))
const hasResult = computed(() => libraryStore.result?.root === appStore.activeGameRoot)
const files = computed<readonly LibraryVarFile[]>(() =>
  hasResult.value ? (libraryStore.result?.files ?? []) : []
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
  stats.value.totalSize > 0
    ? Math.round((stats.value.duplicateBytes / stats.value.totalSize) * 100)
    : 0
)
const healthScore = computed(() => calculateLibraryHealth(stats.value))
const healthHint = computed(() => {
  if (stats.value.totalVars === 0) return t('pages.dataStatistics.emptyHint')
  return duplicateRatio.value >= 20
    ? t('pages.dataStatistics.healthBad', { n: duplicateRatio.value })
    : t('pages.dataStatistics.healthGood')
})
const scanIssues = computed(() => (hasResult.value ? (libraryStore.result?.issues.length ?? 0) : 0))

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
    value:
      presetCount.value === null
        ? '—'
        : `${presetCount.value.toLocaleString()}${t('pages.dataStatistics.unitItem')}`,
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
    const range =
      SIZE_RANGES.value.find((item) => file.size < item.max) ?? SIZE_RANGES.value.at(-1)!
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
            const dir = joinRoot(root, relative)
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
        :label="
          libraryStore.progress.phase === 'hashing'
            ? t('pages.sweep.hashing')
            : t('pages.sweep.scanning')
        "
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
                  <th class="stats__th stats__th--action">
                    {{ t('pages.dataStatistics.colActions') }}
                  </th>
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
                      <template #icon
                        ><NIcon size="15"><AppIcon name="folder" /></NIcon
                      ></template>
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
                  <th class="stats__th stats__th--num">
                    {{ t('pages.dataStatistics.colVersions') }}
                  </th>
                  <th class="stats__th stats__th--num">
                    {{ t('pages.dataStatistics.colLatest') }}
                  </th>
                  <th class="stats__th stats__th--num">
                    {{ t('pages.dataStatistics.colTotalSize') }}
                  </th>
                </tr>
              </thead>
              <tbody class="stats__version-list">
                <tr
                  v-for="(group, index) in stats.versionGroups.slice(0, 20)"
                  :key="group.packageName"
                >
                  <td class="stats__td stats__td--num vt-num">{{ index + 1 }}</td>
                  <td class="stats__td">
                    <span class="stats__version-name" :title="group.packageName">{{
                      group.packageName
                    }}</span>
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

      <!-- ── 评分标注（B5）：人工星级，落 varAnnotationTable ── -->
      <template v-else-if="activeTab === 'ratings'">
        <Panel class="stats__card">
          <div class="stats__card-head">
            <h2 class="stats__card-title">{{ t('pages.dataStatistics.tabs.ratings') }}</h2>
            <span v-if="ratings.length" class="stats__rating-summary vt-num">
              {{
                t('pages.dataStatistics.ratingSummary', {
                  n: ratings.length,
                  avg: ratingAverage.toFixed(2)
                })
              }}
            </span>
          </div>
          <div class="stats__card-body">
            <div class="stats__rating-toolbar">
              <input
                v-model="ratingSearch"
                class="stats__input"
                type="search"
                :placeholder="t('pages.dataStatistics.ratingSearch')"
                :aria-label="t('pages.dataStatistics.ratingSearch')"
              />
            </div>

            <div v-if="ratings.length > 0" class="stats__rating-bars">
              <div
                v-for="bucket in ratingDistribution"
                :key="bucket.stars"
                class="stats__rating-bar"
              >
                <span class="stats__rating-stars">{{ '★'.repeat(bucket.stars) }}</span>
                <span class="stats__rating-meter">
                  <span
                    class="stats__rating-fill"
                    :style="{
                      width: `${ratings.length ? (bucket.count / ratings.length) * 100 : 0}%`
                    }"
                  />
                </span>
                <span class="stats__rating-count vt-num">{{ bucket.count }}</span>
              </div>
            </div>

            <table v-if="filteredRatings.length > 0" class="stats__table">
              <thead>
                <tr>
                  <th class="stats__th">{{ t('pages.dataStatistics.ratingPackage') }}</th>
                  <th class="stats__th stats__th--num">
                    {{ t('pages.dataStatistics.ratingStars') }}
                  </th>
                  <th class="stats__th stats__th--num">
                    {{ t('pages.dataStatistics.ratingUpdated') }}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in filteredRatings" :key="row.filename">
                  <td class="stats__td" :title="row.filename">{{ row.filename }}</td>
                  <td class="stats__td stats__td--num">
                    <NRate
                      :value="row.rating"
                      size="small"
                      :clearable="false"
                      @update:value="(value: number) => void setRating(row.filename, value)"
                    />
                  </td>
                  <td class="stats__td stats__td--num vt-num">
                    {{ new Date(row.updatedAt).toLocaleDateString() }}
                  </td>
                </tr>
              </tbody>
            </table>
            <p v-else class="stats__empty">
              {{ t('pages.dataStatistics.ratingEmpty') }}
            </p>
            <p class="stats__hint">{{ t('pages.dataStatistics.ratingHint') }}</p>
          </div>
        </Panel>
      </template>

      <!-- ── 趋势洞察（B5）：每次扫描完成写一条快照 ── -->
      <template v-else>
        <Panel class="stats__card">
          <div class="stats__card-head">
            <h2 class="stats__card-title">{{ t('pages.dataStatistics.tabs.trends') }}</h2>
            <span v-if="snapshots.length" class="stats__rating-summary vt-num">
              {{ t('pages.dataStatistics.trendPoints', { n: snapshots.length }) }}
            </span>
          </div>
          <div class="stats__card-body">
            <template v-if="snapshots.length > 0">
              <div class="stats__trend">
                <svg class="stats__trend-svg" viewBox="0 0 100 40" preserveAspectRatio="none">
                  <polyline
                    class="stats__trend-line stats__trend-line--total"
                    :points="trendPoints('bytes')"
                  />
                  <polyline
                    class="stats__trend-line stats__trend-line--dup"
                    :points="trendPoints('duplicateBytes')"
                  />
                </svg>
                <div class="stats__trend-legend">
                  <span class="stats__trend-key stats__trend-key--total">
                    {{ t('pages.dataStatistics.trendTotal') }}
                  </span>
                  <span class="stats__trend-key stats__trend-key--dup">
                    {{ t('pages.dataStatistics.trendDuplicate') }}
                  </span>
                </div>
              </div>

              <div v-if="trendDelta" class="stats__trend-delta">
                <span>{{ t('pages.dataStatistics.trendDeltaVars', { n: trendDelta.total }) }}</span>
                <span>
                  {{
                    t('pages.dataStatistics.trendDeltaBytes', {
                      value: formatBytes(trendDelta.bytes)
                    })
                  }}
                </span>
                <span>
                  {{
                    t('pages.dataStatistics.trendDeltaDuplicate', {
                      value: formatBytes(trendDelta.duplicateBytes)
                    })
                  }}
                </span>
              </div>

              <table class="stats__table">
                <thead>
                  <tr>
                    <th class="stats__th">{{ t('pages.dataStatistics.trendTime') }}</th>
                    <th class="stats__th stats__th--num">
                      {{ t('pages.dataStatistics.trendVars') }}
                    </th>
                    <th class="stats__th stats__th--num">
                      {{ t('pages.dataStatistics.trendSize') }}
                    </th>
                    <th class="stats__th stats__th--num">
                      {{ t('pages.dataStatistics.trendDup') }}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="row in [...snapshots].reverse()" :key="row.id">
                    <td class="stats__td vt-num">{{ new Date(row.takenAt).toLocaleString() }}</td>
                    <td class="stats__td stats__td--num vt-num">{{ row.total }}</td>
                    <td class="stats__td stats__td--num vt-num">{{ formatBytes(row.bytes) }}</td>
                    <td class="stats__td stats__td--num vt-num">
                      {{ formatBytes(row.duplicateBytes) }}
                    </td>
                  </tr>
                </tbody>
              </table>
            </template>
            <p v-else class="stats__empty">
              {{ t('pages.dataStatistics.trendEmpty') }}
            </p>
            <p class="stats__hint">{{ t('pages.dataStatistics.trendHint') }}</p>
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

.stats__rating-summary {
  font-size: var(--vt-font-size-sm);
  font-variant-numeric: tabular-nums;
  color: var(--vt-text-tertiary);
}

.stats__rating-toolbar {
  margin-bottom: var(--vt-space-3);
}

.stats__input {
  width: 100%;
  max-width: 320px;
  padding: 4px 8px;
  border: 1px solid var(--vt-border-1);
  border-radius: 4px;
  background: var(--vt-bg-2);
  color: var(--vt-text-primary);
  font-size: var(--vt-font-size-sm);
}

.stats__input:focus-visible {
  border-color: var(--vt-primary);
  outline: none;
}

.stats__rating-bars {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: var(--vt-space-4);
  max-width: 420px;
}

.stats__rating-bar {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  font-size: var(--vt-font-size-sm);
}

.stats__rating-stars {
  flex: none;
  width: 64px;
  color: var(--vt-warning, #d48806);
  letter-spacing: 1px;
}

.stats__rating-meter {
  flex: 1;
  height: 8px;
  border-radius: 4px;
  background: var(--vt-bg-2);
  overflow: hidden;
}

.stats__rating-fill {
  display: block;
  height: 100%;
  background: var(--vt-primary);
}

.stats__rating-count {
  flex: none;
  width: 40px;
  text-align: right;
  color: var(--vt-text-tertiary);
}

.stats__trend {
  margin-bottom: var(--vt-space-3);
}

.stats__trend-svg {
  width: 100%;
  height: 160px;
  border: 1px solid var(--vt-border-1);
  border-radius: 6px;
  background: var(--vt-bg-2);
}

.stats__trend-line {
  fill: none;
  stroke-width: 1.2;
  vector-effect: non-scaling-stroke;
}

.stats__trend-line--total {
  stroke: var(--vt-primary);
}

.stats__trend-line--dup {
  stroke: var(--vt-warning, #d48806);
  stroke-dasharray: 3 2;
}

.stats__trend-legend {
  display: flex;
  gap: var(--vt-space-4);
  margin-top: 6px;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.stats__trend-key--total::before,
.stats__trend-key--dup::before {
  content: '';
  display: inline-block;
  width: 18px;
  height: 2px;
  margin-right: 6px;
  vertical-align: middle;
}

.stats__trend-key--total::before {
  background: var(--vt-primary);
}

.stats__trend-key--dup::before {
  background: var(--vt-warning, #d48806);
}

.stats__trend-delta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-4);
  margin-bottom: var(--vt-space-3);
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-secondary);
}

.stats__hint {
  margin-top: var(--vt-space-3);
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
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
