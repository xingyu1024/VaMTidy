<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import {
  NButton,
  NIcon,
  NProgress,
  NSpin,
  NTabPane,
  NTimeline,
  NTimelineItem,
  NTabs,
  useMessage
} from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import Panel from '../../components/common/Panel.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import { useAppStore } from '../../stores/app'
import { api } from '../../api'
import { loadStatisticsSource } from '../../db/repositories'
import {
  categoryColor,
  computeStatistics,
  emptyStatisticsModel,
  type StatisticsModel,
  type TimelineEvent,
  type TimelineType
} from '../../utils/statistics-model'
import { formatBytes as formatBytesExact } from '../../utils/format'

/**
 * 数据统计（1.2.2 `MemberStatistics`）四个标签逐页对齐（2026-12-10）：
 *
 * - 总览概况：概况（3 KPI）+ 存储空间分布（资源库目录树）+ 资源库健康度
 *   （解析异常环） + 类别分布（conic 环 + 图例卡）。
 * - 资源分析：作者 TOP 20 / 文件大小分布 / 多版本包 TOP 20 / 热门依赖 TOP 15。
 * - 评分标注：评分分布 / 标签排行 / 合集覆盖率 / 合集 VAR 分布 TOP 20；
 *   评分入口在 VAR 详情抽屉（与原版同位置），本页只做统计。
 * - 趋势洞察：资源增长趋势（meta.json 创建月份）+ 最近动态。
 *
 * 数据全部来自 5 个 Dexie 库（`loadStatisticsSource`），算法在
 * `utils/statistics-model.ts` 的纯函数里，与 1.2.2 `useStatisticsData()` 同口径。
 * 原版用 ECharts 画增长趋势与标签云；本仓按 P6 不引入图表库，增长趋势用
 * 内联 SVG 双序列折线，标签云退化为字号分级的标签墙（见 D-61）。
 */

const { t, te } = useI18n()
const router = useRouter()
const appStore = useAppStore()
const message = useMessage()

type TabKey = 'overview' | 'resources' | 'annotations' | 'trends'
const activeTab = ref<TabKey>('overview')

const loading = ref(true)
const model = ref<StatisticsModel>(emptyStatisticsModel())

const overview = computed(() => model.value.overview)
const health = computed(() => overview.value.parseErrorStats)
const categories = computed(() => overview.value.categoryDistribution)
const resources = computed(() => model.value.resources)
const annotations = computed(() => model.value.annotations)
const trends = computed(() => model.value.trends)

function formatSize(bytes: number): string {
  return formatBytesExact(bytes, { digits: 2, space: false, maxUnit: 4 })
}

function percentText(value: number): string {
  return `${value.toFixed(1)}%`
}

const kpis = computed(() => [
  {
    key: 'packages' as const,
    label: t('pages.dataStatistics.kpi.totalPackages'),
    value: overview.value.totalPackages.toLocaleString(),
    suffix: t('pages.dataStatistics.unitItem'),
    icon: 'cube' as const,
    color: '#18a058',
    variant: 'animation' as const
  },
  {
    key: 'size' as const,
    label: t('pages.dataStatistics.kpi.totalSize'),
    value: formatSize(overview.value.totalFileSize),
    suffix: '',
    icon: 'cloud' as const,
    color: '#2080f0',
    variant: 'size' as const
  },
  {
    key: 'presets' as const,
    label: t('pages.dataStatistics.kpi.presets'),
    value: overview.value.totalPresets.toLocaleString(),
    suffix: t('pages.dataStatistics.unitItem'),
    icon: 'preset' as const,
    color: '#8a2be2',
    variant: 'animation' as const
  }
])

// ── 存储空间分布 ──────────────────────────────────────────────────
const directoryRows = computed(() => model.value.directories)

// ── 资源库健康度 ──────────────────────────────────────────────────
const gaugeStyle = computed(() => {
  const stats = health.value
  if (stats.errorCount === 0) {
    return {
      background: 'conic-gradient(var(--vt-success) 0deg 360deg)',
      WebkitMask: 'radial-gradient(transparent 58%, #000 58%)',
      mask: 'radial-gradient(transparent 58%, #000 58%)'
    }
  }
  const degrees = (stats.errorRate / 100) * 360
  return {
    background: `conic-gradient(var(--vt-error) 0deg ${degrees}deg, var(--vt-divider) ${degrees}deg 360deg)`,
    WebkitMask: 'radial-gradient(transparent 58%, #000 58%)',
    mask: 'radial-gradient(transparent 58%, #000 58%)'
  }
})

function errorStatusLabel(status: string): string {
  const key = `pages.dataStatistics.health.status.${status}`
  return te(key) ? t(key) : status
}

function openAllAbnormal(): void {
  void router.push({ path: '/resources/varfile', query: { filterAbnormal: 'true' } })
}

async function openDir(path: string): Promise<void> {
  if (!path) return
  try {
    await api.path.openFolder(path)
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

// ── 类别分布 ──────────────────────────────────────────────────────
const categoryRows = computed(() => {
  const list = categories.value
  if (list.length <= 15) return list.map((item) => ({ ...item, merged: false }))
  const visible = list.slice(0, 15)
  const rest = list.slice(15).reduce((sum, item) => sum + item.count, 0)
  const total = list.reduce((sum, item) => sum + item.count, 0)
  return [
    ...visible.map((item) => ({ ...item, merged: false })),
    {
      name: 'other' as const,
      count: rest,
      percentage: total ? (rest / total) * 100 : 0,
      merged: true
    }
  ]
})

const categoryTotal = computed(() => categories.value.reduce((sum, item) => sum + item.count, 0))

function ringBackground(
  items: readonly { count: number; color: string }[],
  total: number
): Record<string, string> {
  const mask = 'radial-gradient(transparent 55%, #000 55%)'
  if (items.length === 0 || total <= 0) {
    return {
      background: 'conic-gradient(var(--vt-divider) 0deg 360deg)',
      WebkitMask: mask,
      mask
    }
  }
  let cursor = 0
  const segments = items.map((item) => {
    const start = cursor
    cursor += (item.count / total) * 360
    return `${item.color} ${start}deg ${cursor}deg`
  })
  return { background: `conic-gradient(${segments.join(', ')})`, WebkitMask: mask, mask }
}

const categoryRingStyle = computed(() => {
  const list = categoryRows.value.map((item) => ({
    count: item.count,
    color: categoryColor(item.name)
  }))
  return ringBackground(list, categoryTotal.value)
})

// ── 资源分析 ──────────────────────────────────────────────────────
const authorMax = computed(() =>
  Math.max(1, ...resources.value.authorRanking.map((row) => row.count))
)

const AUTHOR_MEDALS = [
  'linear-gradient(90deg, #B8860B 0%, #FFD700 100%)',
  'linear-gradient(90deg, #6B7280 0%, #C0C0C0 100%)',
  'linear-gradient(90deg, #7C3F1E 0%, #CD7F32 100%)'
]

function authorBarStyle(index: number, count: number): Record<string, string> {
  const width = `${Math.min(100, (count / authorMax.value) * 100)}%`
  if (index < 3) return { width, background: AUTHOR_MEDALS[index] }
  return {
    width,
    background:
      'linear-gradient(90deg, color-mix(in srgb, var(--vt-primary) 30%, transparent) 0%, var(--vt-primary) 100%)',
    opacity: index < 10 ? '0.8' : '0.6'
  }
}

const dependencyMax = computed(() =>
  Math.max(1, ...resources.value.dependencyRanking.map((row) => row.count))
)

// ── 评分标注 ──────────────────────────────────────────────────────
const ratingRows = computed(() =>
  annotations.value.ratingDistribution.filter((item) => item.count > 0)
)

const ratingRingStyle = computed(() => {
  const list = ratingRows.value.map((item) => ({ count: item.count, color: item.color }))
  // 原版环图按「所有档位（含未评分）」的总数铺满 360°；只用 totalRated 会让
  // 未评分段的占比越界（扇区角度总和 > 360）。
  return ringBackground(
    list,
    ratingRows.value.reduce((sum, item) => sum + item.count, 0)
  )
})

const tagMax = computed(() => Math.max(1, ...annotations.value.tagRanking.map((tag) => tag.count)))

const collectionMax = computed(() =>
  Math.max(1, ...annotations.value.collectionRanking.map((row) => row.count))
)

function tagFontSize(count: number): string {
  return `${Math.round(12 + (count / tagMax.value) * 12)}px`
}

// ── 趋势洞察 ──────────────────────────────────────────────────────
const growth = computed(() => trends.value.growthTrend)
const timeline = computed(() => trends.value.recentTimeline)

const chart = computed(() => {
  const rows = growth.value
  const width = 640
  const height = 260
  const left = 48
  const right = 48
  const top = 30
  const bottom = 42
  const innerW = width - left - right
  const innerH = height - top - bottom
  const maxNew = Math.max(1, ...rows.map((row) => row.newCount))
  const maxCumulative = Math.max(1, ...rows.map((row) => row.cumulative))
  const step = rows.length > 1 ? innerW / (rows.length - 1) : 0
  const x = (index: number): number => (rows.length > 1 ? left + index * step : left + innerW / 2)
  const yNew = (value: number): number => top + innerH - (value / maxNew) * innerH
  const yCum = (value: number): number => top + innerH - (value / maxCumulative) * innerH

  const newPoints = rows.map((row, index) => `${x(index)},${yNew(row.newCount)}`).join(' ')
  const cumulativePoints = rows.map((row, index) => `${x(index)},${yCum(row.cumulative)}`).join(' ')
  const areaPoints =
    rows.length > 1
      ? `${left},${top + innerH} ${cumulativePoints} ${left + innerW},${top + innerH}`
      : ''

  const formatTick = (value: number, max: number): string =>
    max <= 4 ? String(Math.round(value * 10) / 10) : String(Math.round(value))
  const yTicks = [0, 0.5, 1].map((ratio) => ({
    y: top + innerH - ratio * innerH,
    newLabel: formatTick(maxNew * ratio, maxNew),
    cumulativeLabel: formatTick(maxCumulative * ratio, maxCumulative)
  }))

  const labelStep = Math.max(1, Math.ceil(rows.length / 12))
  const xLabels = rows
    .map((row, index) => ({ x: x(index), text: row.month, index }))
    .filter((item) => item.index % labelStep === 0 || item.index === rows.length - 1)

  const dots = rows.map((row, index) => ({
    x: x(index),
    newY: yNew(row.newCount),
    cumulativeY: yCum(row.cumulative)
  }))

  return {
    width,
    height,
    left,
    right,
    top,
    bottom,
    innerW,
    innerH,
    newPoints,
    cumulativePoints,
    areaPoints,
    yTicks,
    xLabels,
    dots,
    maxNew,
    maxCumulative
  }
})

const TIMELINE_ICONS: Record<TimelineType, string> = {
  package: 'cube',
  collection: 'collection',
  annotation: 'star',
  preset: 'preset'
}

const TIMELINE_TYPES: Record<TimelineType, 'success' | 'error' | 'warning' | 'info'> = {
  package: 'success',
  collection: 'error',
  annotation: 'warning',
  preset: 'info'
}

function eventTypeLabel(type: TimelineType): string {
  return t(`pages.dataStatistics.trends.eventType.${type}`)
}

function eventTitle(event: TimelineEvent): string {
  if (event.batchCount && event.batchCount > 1) {
    return t('pages.dataStatistics.trends.eventBatch', {
      n: event.batchCount,
      type: eventTypeLabel(event.type)
    })
  }
  switch (event.type) {
    case 'package':
      return t('pages.dataStatistics.trends.eventPackage', { name: event.title })
    case 'collection':
      return t('pages.dataStatistics.trends.eventCollection', { name: event.title })
    case 'annotation':
      return t('pages.dataStatistics.trends.eventAnnotation', { name: event.title })
    default:
      return t('pages.dataStatistics.trends.eventPreset', { name: event.title })
  }
}

function eventContent(event: TimelineEvent): string {
  if (event.batchCount && event.batchCount > 1) {
    const titles = (event.batchTitles ?? []).join('、')
    return event.batchCount > 3
      ? t('pages.dataStatistics.trends.eventMore', { names: titles })
      : titles
  }
  if (event.type === 'collection') {
    return event.meta === 'dynamic'
      ? t('pages.dataStatistics.trends.dynamicCollection')
      : t('pages.dataStatistics.trends.manualCollection')
  }
  if (event.type === 'annotation') {
    return event.rating && event.rating > 0
      ? t('pages.dataStatistics.trends.ratingMeta', { n: event.rating })
      : t('pages.dataStatistics.trends.annotationMeta')
  }
  return ''
}

function relativeTime(time: number): string {
  const diff = Date.now() - time
  const hour = 60 * 60 * 1000
  const day = 24 * hour
  if (diff >= 0 && diff < day) {
    const hours = Math.floor(diff / day)
    if (hours <= 0) {
      const minutes = Math.floor(diff / (60 * 1000))
      return minutes <= 0
        ? t('pages.dataStatistics.trends.justNow')
        : t('pages.dataStatistics.trends.minutesAgo', { n: minutes })
    }
    return t('pages.dataStatistics.trends.hoursAgo', { n: hours })
  }
  if (diff >= day && diff < 7 * day) {
    return t('pages.dataStatistics.trends.daysAgo', { n: Math.floor(diff / day) })
  }
  const date = new Date(time)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate()
  ).padStart(2, '0')}`
}

// ── 数据加载 ──────────────────────────────────────────────────────
async function load(): Promise<void> {
  loading.value = true
  try {
    // 1.2.2 的统计页只读库；库由启动同步维护。这里等一轮包索引同步，
    // 避免用户刚打开应用就进统计页时读到空库（依赖阶段不阻塞统计）。
    if (appStore.activeGameRoot) await appStore.runLibrarySync(false)
    const source = await loadStatisticsSource()
    model.value = computeStatistics(source)
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void load()
})
</script>

<template>
  <div class="stats">
    <PageTitle :title="t('pages.dataStatistics.title')" />

    <NTabs v-model:value="activeTab" type="line" animated class="stats__tabs">
      <NTabPane name="overview" :tab="t('pages.dataStatistics.tabs.overview')">
        <NSpin :show="loading">
          <div class="stats__tab">
            <Panel :title="t('pages.dataStatistics.overviewTitle')" class="stats__card">
              <div class="stats__kpis">
                <div v-for="kpi in kpis" :key="kpi.key" class="stats__kpi">
                  <span class="stats__kpi-icon" :style="{ backgroundColor: `${kpi.color}33` }">
                    <NIcon :size="22" :color="kpi.color"><AppIcon :name="kpi.icon" /></NIcon>
                  </span>
                  <div class="stats__kpi-body">
                    <span class="stats__kpi-label">{{ kpi.label }}</span>
                    <span
                      class="stats__kpi-value"
                      :class="{ 'stats__kpi-value--gradient': kpi.variant === 'size' }"
                    >
                      {{ kpi.value }}<small v-if="kpi.suffix">{{ kpi.suffix }}</small>
                    </span>
                  </div>
                </div>
              </div>
            </Panel>

            <div class="stats__stack">
              <!-- 存储空间分布：资源库目录树（原版默认展开全部行） -->
              <Panel :title="t('pages.dataStatistics.storageTitle')" class="stats__card">
                <table class="stats__table">
                  <thead>
                    <tr>
                      <th class="stats__th">{{ t('pages.dataStatistics.colDir') }}</th>
                      <th class="stats__th stats__th--num">
                        {{ t('pages.dataStatistics.colCount') }}
                      </th>
                      <th class="stats__th stats__th--num">
                        {{ t('pages.dataStatistics.colSize') }}
                      </th>
                      <th class="stats__th stats__th--share">
                        {{ t('pages.dataStatistics.colShare') }}
                      </th>
                      <th class="stats__th stats__th--action">
                        {{ t('pages.dataStatistics.colActions') }}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="row in directoryRows" :key="row.key">
                      <td class="stats__td">
                        <span
                          class="stats__dir-name"
                          :style="{ paddingLeft: `${row.depth * 20}px` }"
                        >
                          {{ row.isOrphan ? t('pages.dataStatistics.unassigned') : row.name }}
                        </span>
                      </td>
                      <td class="stats__td stats__td--num vt-num">{{ row.fileCount }}</td>
                      <td class="stats__td stats__td--num vt-num">
                        {{ formatSize(row.totalSize) }}
                      </td>
                      <td class="stats__td">
                        <div class="stats__share">
                          <span class="stats__track">
                            <span
                              class="stats__fill"
                              :style="{ width: `${row.percentage}%`, background: row.color }"
                            ></span>
                          </span>
                          <span class="stats__share-label vt-num">{{
                            percentText(row.percentage * 100)
                          }}</span>
                        </div>
                      </td>
                      <td class="stats__td stats__td--action">
                        <NButton
                          quaternary
                          circle
                          size="tiny"
                          :disabled="!row.path"
                          :aria-label="t('pages.dataStatistics.openDir')"
                          @click="openDir(row.path)"
                        >
                          <template #icon
                            ><NIcon :size="15"><AppIcon name="folder" /></NIcon
                          ></template>
                        </NButton>
                      </td>
                    </tr>
                  </tbody>
                </table>
                <p v-if="directoryRows.length === 0" class="stats__empty">
                  {{ t('pages.dataStatistics.emptyHint') }}
                </p>
              </Panel>

              <!-- 资源库健康度：解析异常环 + 按状态拆解 -->
              <Panel :title="t('pages.dataStatistics.health.title')" class="stats__card">
                <div class="stats__health">
                  <div class="stats__gauge-wrap">
                    <div class="stats__gauge-ring" :style="gaugeStyle"></div>
                    <div class="stats__gauge-center">
                      <template v-if="health.errorCount > 0">
                        <span class="stats__gauge-count vt-num">{{ health.errorCount }}</span>
                        <span class="stats__gauge-sub">
                          {{ t('pages.dataStatistics.health.errorCount') }}
                        </span>
                        <span class="stats__gauge-rate vt-num"
                          >{{ health.errorRate.toFixed(1) }}%</span
                        >
                      </template>
                      <template v-else>
                        <NIcon :size="36" color="var(--vt-success)">
                          <AppIcon name="selectCircle" />
                        </NIcon>
                        <span class="stats__gauge-ok">{{
                          t('pages.dataStatistics.health.allOk')
                        }}</span>
                      </template>
                    </div>
                  </div>
                  <div class="stats__health-breakdown">
                    <template v-if="health.errorCount > 0">
                      <div
                        v-for="item in health.breakdown"
                        :key="item.status"
                        class="stats__break-row"
                      >
                        <div class="stats__break-head">
                          <span class="stats__break-label">{{
                            errorStatusLabel(item.status)
                          }}</span>
                          <span class="stats__break-count vt-num">
                            {{ t('pages.dataStatistics.health.countUnit', { n: item.count }) }}
                          </span>
                        </div>
                        <NProgress
                          type="line"
                          :percentage="Math.round(item.percentage)"
                          :color="item.fixable ? 'var(--vt-warning)' : 'var(--vt-error)'"
                          rail-color="var(--vt-divider)"
                          indicator-placement="inside"
                        />
                      </div>
                    </template>
                    <div v-else class="stats__break-empty">
                      {{
                        t('pages.dataStatistics.health.noError', {
                          n: health.scannedCount.toLocaleString()
                        })
                      }}
                    </div>
                  </div>
                </div>
                <div class="stats__health-footer">
                  <span v-if="health.errorCount > 0" class="stats__health-disk">
                    {{
                      t('pages.dataStatistics.health.disk', {
                        value: formatSize(health.errorDiskSize)
                      })
                    }}
                  </span>
                  <span v-else></span>
                  <NButton
                    v-if="health.errorCount > 0"
                    size="small"
                    type="primary"
                    ghost
                    @click="openAllAbnormal"
                  >
                    {{ t('pages.dataStatistics.health.viewAll') }}
                  </NButton>
                </div>
              </Panel>

              <!-- 类别分布：conic 环 + 图例卡 -->
              <Panel :title="t('pages.dataStatistics.category.title')" class="stats__card">
                <div v-if="categoryRows.length > 0" class="stats__category">
                  <div class="stats__ring-wrap">
                    <div class="stats__ring" :style="categoryRingStyle"></div>
                    <div class="stats__ring-center">
                      <span class="stats__ring-total vt-num">{{ categoryTotal }}</span>
                      <span class="stats__ring-label">{{
                        t('pages.dataStatistics.category.total')
                      }}</span>
                    </div>
                  </div>
                  <div class="stats__legend-grid">
                    <div
                      v-for="item in categoryRows"
                      :key="`${item.name}-${item.merged}`"
                      class="stats__legend-card"
                    >
                      <div class="stats__legend-row">
                        <div class="stats__legend-left">
                          <span class="stats__legend-name">
                            {{
                              item.merged
                                ? t('pages.dataStatistics.category.other')
                                : t(`pages.varfile.categories.${item.name}`)
                            }}
                          </span>
                          <span
                            class="stats__legend-count"
                            :style="{ color: categoryColor(item.name) }"
                          >
                            {{ item.count }}
                          </span>
                        </div>
                        <div class="stats__legend-right">
                          <NProgress
                            type="line"
                            :percentage="item.percentage"
                            :color="categoryColor(item.name)"
                            :height="10"
                            :show-indicator="false"
                          />
                          <span class="stats__legend-pct vt-num">{{
                            percentText(item.percentage)
                          }}</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
                <p v-else class="stats__empty">{{ t('pages.dataStatistics.category.empty') }}</p>
              </Panel>
            </div>
          </div>
        </NSpin>
      </NTabPane>

      <NTabPane name="resources" :tab="t('pages.dataStatistics.tabs.resources')">
        <NSpin :show="loading">
          <div class="stats__tab">
            <Panel :title="t('pages.dataStatistics.resources.authorTitle')" class="stats__card">
              <div v-if="resources.authorRanking.length > 0" class="stats__rank-list">
                <div
                  v-for="(author, index) in resources.authorRanking"
                  :key="`${author.author}-${index}`"
                  class="stats__rank-row"
                >
                  <span class="stats__rank-num">
                    <span v-if="index < 3" class="stats__rank-top">{{ index + 1 }}</span>
                    <span v-else class="stats__rank-plain">{{ index + 1 }}</span>
                  </span>
                  <span class="stats__rank-name" :title="author.author">{{ author.author }}</span>
                  <span class="stats__rank-bar">
                    <span class="stats__rank-track">
                      <span
                        class="stats__rank-fill"
                        :style="authorBarStyle(index, author.count)"
                      ></span>
                    </span>
                    <span
                      class="stats__rank-inline vt-num"
                      :class="{ 'stats__rank-inline--inner': author.count / authorMax > 0.5 }"
                      :style="{ left: `${Math.min(100, (author.count / authorMax) * 100)}%` }"
                    >
                      {{ author.count }}
                    </span>
                  </span>
                  <span class="stats__rank-pct vt-num">{{ percentText(author.percentage) }}</span>
                </div>
              </div>
              <p v-else class="stats__empty">
                {{ t('pages.dataStatistics.resources.authorEmpty') }}
              </p>
            </Panel>

            <Panel :title="t('pages.dataStatistics.resources.sizeTitle')" class="stats__card">
              <div class="stats__size-list">
                <div
                  v-for="item in resources.sizeDistribution"
                  :key="item.label"
                  class="stats__size-row"
                >
                  <span class="stats__size-label">{{ item.label }}</span>
                  <NProgress
                    type="line"
                    :percentage="Math.min(100, Math.round(item.percentage))"
                    indicator-placement="inside"
                  />
                  <span class="stats__size-count">{{ item.count }}</span>
                </div>
              </div>
            </Panel>

            <Panel :title="t('pages.dataStatistics.resources.versionTitle')" class="stats__card">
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
                    v-for="(group, index) in resources.versionAnalysis"
                    :key="group.authorPackage"
                  >
                    <td class="stats__td stats__td--num vt-num">{{ index + 1 }}</td>
                    <td class="stats__td">
                      <span class="stats__version-name" :title="group.authorPackage">
                        {{ group.authorPackage }}
                      </span>
                    </td>
                    <td class="stats__td stats__td--num vt-num">{{ group.versionCount }}</td>
                    <td class="stats__td stats__td--num vt-num">{{ group.latestVersion }}</td>
                    <td class="stats__td stats__td--num vt-num">
                      {{ formatSize(group.totalSize) }}
                    </td>
                  </tr>
                </tbody>
              </table>
              <p v-if="resources.versionAnalysis.length === 0" class="stats__empty">
                {{ t('pages.dataStatistics.resources.versionEmpty') }}
              </p>
            </Panel>

            <Panel :title="t('pages.dataStatistics.resources.depsTitle')" class="stats__card">
              <div v-if="resources.dependencyRanking.length > 0" class="stats__bar-list">
                <div
                  v-for="(row, index) in resources.dependencyRanking"
                  :key="`${row.dependency}-${index}`"
                  class="stats__bar-row"
                >
                  <span class="stats__bar-rank">
                    <span v-if="index < 3" class="stats__rank-top">{{ index + 1 }}</span>
                    <span v-else class="stats__rank-plain">{{ index + 1 }}</span>
                  </span>
                  <span class="stats__bar-name" :title="row.dependency">{{ row.dependency }}</span>
                  <span class="stats__bar-track">
                    <span
                      class="stats__bar-fill"
                      :style="{ width: `${Math.min(100, (row.count / dependencyMax) * 100)}%` }"
                    ></span>
                  </span>
                  <span class="stats__bar-count">{{ row.count }}</span>
                </div>
              </div>
              <p v-else class="stats__empty">{{ t('pages.dataStatistics.resources.depsEmpty') }}</p>
            </Panel>
          </div>
        </NSpin>
      </NTabPane>

      <NTabPane name="annotations" :tab="t('pages.dataStatistics.tabs.ratings')">
        <NSpin :show="loading">
          <div class="stats__tab">
            <Panel :title="t('pages.dataStatistics.annotations.ratingTitle')" class="stats__card">
              <div class="stats__rating-layout">
                <div class="stats__ring-wrap">
                  <template v-if="ratingRows.length === 0">
                    <div class="stats__rating-empty">
                      {{ t('pages.dataStatistics.annotations.ratingEmpty') }}
                    </div>
                  </template>
                  <template v-else>
                    <div class="stats__ring" :style="ratingRingStyle"></div>
                    <div class="stats__ring-center">
                      <span class="stats__ring-total vt-num">{{ annotations.totalRated }}</span>
                      <span class="stats__ring-label">{{
                        t('pages.dataStatistics.annotations.rated')
                      }}</span>
                    </div>
                  </template>
                </div>
                <div class="stats__legend-grid">
                  <div
                    v-for="item in annotations.ratingDistribution"
                    :key="item.tier"
                    class="stats__legend-card"
                  >
                    <div class="stats__legend-row">
                      <div class="stats__legend-left">
                        <span class="stats__legend-name">
                          {{
                            item.tier === 'unrated'
                              ? t('pages.dataStatistics.annotations.unrated')
                              : item.label
                          }}
                        </span>
                        <span class="stats__legend-count" :style="{ color: item.color }">
                          {{ item.count }}
                        </span>
                      </div>
                      <div class="stats__legend-right">
                        <NProgress
                          type="line"
                          :percentage="item.percentage"
                          :color="item.color"
                          :height="10"
                          :show-indicator="false"
                          rail-color="var(--vt-divider)"
                        />
                        <span class="stats__legend-pct vt-num">{{
                          percentText(item.percentage)
                        }}</span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </Panel>

            <Panel :title="t('pages.dataStatistics.annotations.tagTitle')" class="stats__card">
              <template v-if="annotations.tagRanking.length > 0">
                <p class="stats__hint stats__hint--top">
                  {{ t('pages.dataStatistics.annotations.tagUsage') }}
                </p>
                <div class="stats__tag-cloud">
                  <span
                    v-for="tag in annotations.tagRanking"
                    :key="tag.id"
                    class="stats__tag-chip"
                    :style="{
                      fontSize: tagFontSize(tag.count),
                      background: tag.color,
                      borderColor: tag.color
                    }"
                  >
                    {{ tag.name }}
                  </span>
                </div>
                <div class="stats__divider"></div>
                <p class="stats__hint stats__hint--top">
                  {{ t('pages.dataStatistics.annotations.top15') }}
                </p>
                <div class="stats__bar-list">
                  <div
                    v-for="(tag, index) in annotations.tagRanking.slice(0, 15)"
                    :key="tag.id"
                    class="stats__bar-row"
                  >
                    <span class="stats__bar-rank">
                      <span v-if="index < 3" class="stats__rank-top">{{ index + 1 }}</span>
                      <span v-else class="stats__rank-plain">{{ index + 1 }}</span>
                    </span>
                    <span class="stats__tag-label" :style="{ background: tag.color }">
                      {{ tag.name }}
                    </span>
                    <span class="stats__bar-track">
                      <span
                        class="stats__bar-fill"
                        :style="{ width: `${Math.min(100, (tag.count / tagMax) * 100)}%` }"
                      ></span>
                    </span>
                    <span class="stats__bar-count">{{ tag.count }}</span>
                    <span class="stats__bar-pct vt-num">{{ percentText(tag.percentage) }}</span>
                  </div>
                </div>
              </template>
              <p v-else class="stats__empty">
                {{ t('pages.dataStatistics.annotations.tagEmpty') }}
              </p>
            </Panel>

            <Panel :title="t('pages.dataStatistics.annotations.coverageTitle')" class="stats__card">
              <div class="stats__coverage">
                <div class="stats__coverage-circle">
                  <NProgress
                    type="circle"
                    :percentage="
                      Math.min(100, Math.round(annotations.collectionCoverage.coverageRate))
                    "
                    :stroke-width="10"
                  />
                  <span class="stats__coverage-label">{{
                    t('pages.dataStatistics.annotations.coverage')
                  }}</span>
                </div>
                <div class="stats__coverage-grid">
                  <div class="stats__stat-card">
                    <span class="stats__stat-label">
                      {{ t('pages.dataStatistics.annotations.covered') }}
                    </span>
                    <span class="stats__stat-value vt-num">
                      {{ annotations.collectionCoverage.coveredCount }}
                      <span class="stats__stat-muted">
                        / {{ annotations.collectionCoverage.totalCount }}
                      </span>
                    </span>
                  </div>
                  <div class="stats__stat-card">
                    <span class="stats__stat-label">
                      {{ t('pages.dataStatistics.annotations.avgItems') }}
                    </span>
                    <span class="stats__stat-num vt-num">{{
                      annotations.collectionCoverage.avgItemsPerCollection
                    }}</span>
                  </div>
                  <div class="stats__stat-card">
                    <span class="stats__stat-label">
                      {{ t('pages.dataStatistics.annotations.manual') }}
                    </span>
                    <span class="stats__stat-num vt-num">{{
                      annotations.collectionCoverage.manualCount
                    }}</span>
                  </div>
                  <div class="stats__stat-card">
                    <span class="stats__stat-label">
                      {{ t('pages.dataStatistics.annotations.dynamic') }}
                    </span>
                    <span class="stats__stat-num vt-num">{{
                      annotations.collectionCoverage.dynamicCount
                    }}</span>
                  </div>
                </div>
              </div>
            </Panel>

            <Panel
              :title="t('pages.dataStatistics.annotations.collectionTitle')"
              class="stats__card"
            >
              <div v-if="annotations.collectionRanking.length > 0" class="stats__rank-list">
                <div
                  v-for="(row, index) in annotations.collectionRanking"
                  :key="row.id"
                  class="stats__rank-row"
                >
                  <span class="stats__rank-num">
                    <span v-if="index < 3" class="stats__rank-top">{{ index + 1 }}</span>
                    <span v-else class="stats__rank-plain">{{ index + 1 }}</span>
                  </span>
                  <span
                    class="stats__type-badge"
                    :class="{ 'stats__type-badge--dynamic': row.type === 'dynamic' }"
                  >
                    {{
                      row.type === 'dynamic'
                        ? t('pages.dataStatistics.annotations.typeDynamic')
                        : t('pages.dataStatistics.annotations.typeManual')
                    }}
                  </span>
                  <span class="stats__rank-name" :title="row.name">{{ row.name }}</span>
                  <span class="stats__rank-bar">
                    <span class="stats__rank-track">
                      <span
                        class="stats__rank-fill stats__rank-fill--primary"
                        :style="{
                          width: `${Math.min(100, (row.count / collectionMax) * 100)}%`
                        }"
                      ></span>
                    </span>
                  </span>
                  <span class="stats__bar-count">{{ row.count }}</span>
                  <span class="stats__rank-pct vt-num">{{ percentText(row.percentage) }}</span>
                </div>
              </div>
              <p v-else class="stats__empty">
                {{ t('pages.dataStatistics.annotations.collectionEmpty') }}
              </p>
            </Panel>
          </div>
        </NSpin>
      </NTabPane>

      <NTabPane name="trends" :tab="t('pages.dataStatistics.tabs.trends')">
        <NSpin :show="loading">
          <div class="stats__tab">
            <Panel :title="t('pages.dataStatistics.trends.growthTitle')" class="stats__card">
              <template v-if="growth.length > 0">
                <div class="stats__chart-wrap">
                  <svg
                    class="stats__chart"
                    :viewBox="`0 0 ${chart.width} ${chart.height}`"
                    preserveAspectRatio="xMidYMid meet"
                    role="img"
                    :aria-label="t('pages.dataStatistics.trends.growthTitle')"
                  >
                    <g class="stats__chart-legend">
                      <rect x="210" y="8" width="10" height="10" fill="#2080f0" rx="2" />
                      <text x="226" y="17">{{ t('pages.dataStatistics.trends.newPerMonth') }}</text>
                      <rect x="340" y="8" width="10" height="10" fill="#18a058" rx="2" />
                      <text x="356" y="17">{{ t('pages.dataStatistics.trends.cumulative') }}</text>
                    </g>
                    <g class="stats__chart-grid">
                      <line
                        v-for="tick in chart.yTicks"
                        :key="`grid-${tick.y}`"
                        :x1="chart.left"
                        :x2="chart.left + chart.innerW"
                        :y1="tick.y"
                        :y2="tick.y"
                      />
                      <text
                        v-for="tick in chart.yTicks"
                        :key="`left-${tick.y}`"
                        :x="chart.left - 8"
                        :y="tick.y + 4"
                        text-anchor="end"
                      >
                        {{ tick.newLabel }}
                      </text>
                      <text
                        v-for="tick in chart.yTicks"
                        :key="`right-${tick.y}`"
                        :x="chart.left + chart.innerW + 8"
                        :y="tick.y + 4"
                        text-anchor="start"
                      >
                        {{ tick.cumulativeLabel }}
                      </text>
                      <text
                        v-for="label in chart.xLabels"
                        :key="label.text"
                        :x="label.x"
                        :y="chart.height - 14"
                        text-anchor="middle"
                        class="stats__chart-month"
                      >
                        {{ label.text }}
                      </text>
                    </g>
                    <polygon
                      v-if="chart.areaPoints"
                      class="stats__chart-area"
                      :points="chart.areaPoints"
                    />
                    <polyline
                      class="stats__chart-line stats__chart-line--cum"
                      :points="chart.cumulativePoints"
                    />
                    <polyline
                      class="stats__chart-line stats__chart-line--new"
                      :points="chart.newPoints"
                    />
                    <circle
                      v-for="(dot, index) in chart.dots"
                      :key="`dot-new-${index}`"
                      class="stats__chart-dot stats__chart-dot--new"
                      :cx="dot.x"
                      :cy="dot.newY"
                      r="3"
                    />
                    <circle
                      v-for="(dot, index) in chart.dots"
                      :key="`dot-cum-${index}`"
                      class="stats__chart-dot stats__chart-dot--cum"
                      :cx="dot.x"
                      :cy="dot.cumulativeY"
                      r="3"
                    />
                  </svg>
                </div>
                <p class="stats__hint">{{ t('pages.dataStatistics.trends.growthHint') }}</p>
              </template>
              <p v-else class="stats__empty">{{ t('pages.dataStatistics.trends.growthEmpty') }}</p>
            </Panel>

            <Panel :title="t('pages.dataStatistics.trends.timelineTitle')" class="stats__card">
              <template v-if="timeline.length > 0">
                <div class="stats__timeline">
                  <NTimeline>
                    <NTimelineItem
                      v-for="(event, index) in timeline"
                      :key="`${event.type}-${event.time}-${index}`"
                      :type="TIMELINE_TYPES[event.type]"
                      :title="eventTitle(event)"
                      :content="eventContent(event)"
                      :time="relativeTime(event.time)"
                    >
                      <template #icon>
                        <NIcon :size="18"><AppIcon :name="TIMELINE_ICONS[event.type]" /></NIcon>
                      </template>
                    </NTimelineItem>
                  </NTimeline>
                </div>
              </template>
              <p v-else class="stats__empty">
                {{ t('pages.dataStatistics.trends.timelineEmpty') }}
              </p>
            </Panel>
          </div>
        </NSpin>
      </NTabPane>
    </NTabs>
  </div>
</template>

<style scoped>
.stats {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.stats__tabs {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.stats :deep(.n-tabs) {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.stats :deep(.n-tabs-nav) {
  flex: none;
}

.stats :deep(.n-tabs-pane-wrapper) {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.stats__tab {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  padding-bottom: var(--vt-space-4);
}

.stats__stack {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

/* 原版 n-card（深色）：12px 16px 头 + 24px 左右 20px 底；标题 18/500 */
.stats__card :deep(.panel__head) {
  padding: 19px 24px 20px;
}

.stats__card :deep(.panel__title) {
  font-size: 18px;
  font-weight: 500;
}

.stats__card :deep(.panel__body) {
  padding: 0 24px 20px;
}

/* ── KPI ── */
.stats__kpis {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.stats__kpi {
  display: flex;
  gap: 12px;
  align-items: center;
  min-width: 0;
  padding: 19px 24px 20px;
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
  border-radius: 10px;
}

.stats__kpi-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.stats__kpi-label {
  font-size: 12px;
  color: var(--vt-text-tertiary);
}

.stats__kpi-value {
  font-size: 23px;
  font-weight: 650;
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
}

.stats__kpi-value small {
  margin-left: 3px;
  font-size: 13px;
  font-weight: 400;
  color: var(--vt-text-tertiary);
}

.stats__kpi-value--gradient {
  background: linear-gradient(90deg, #3a7df2 7%, #ff5194 100%);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}

/* ── 表格 ── */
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

.stats__th--share {
  width: 180px;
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
  display: inline-block;
  color: var(--vt-text-primary);
}

.stats__share {
  display: flex;
  gap: 8px;
  align-items: center;
}

.stats__track {
  flex: 1;
  height: 8px;
  overflow: hidden;
  background: var(--vt-divider);
  border-radius: 4px;
}

.stats__fill {
  display: block;
  height: 100%;
  border-radius: 4px;
  transition: width 0.4s ease;
}

.stats__share-label {
  flex: none;
  width: 42px;
  font-size: 12px;
  color: var(--vt-text-tertiary);
  text-align: right;
}

/* ── 健康度 ── */
.stats__health {
  display: flex;
  flex-wrap: wrap;
  gap: 24px;
  align-items: flex-start;
}

.stats__gauge-wrap {
  position: relative;
  flex: 0 0 auto;
  width: 160px;
  height: 160px;
}

.stats__gauge-ring {
  position: absolute;
  inset: 0;
  border-radius: 50%;
}

.stats__gauge-center {
  position: absolute;
  inset: 0;
  z-index: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}

.stats__gauge-count {
  font-size: 32px;
  font-weight: 700;
  line-height: 1.1;
  color: var(--vt-error);
}

.stats__gauge-sub {
  margin-top: 2px;
  font-size: 12px;
  color: var(--vt-text-tertiary);
}

.stats__gauge-rate {
  margin-top: 2px;
  font-size: 13px;
  font-weight: 600;
  color: var(--vt-error);
}

.stats__gauge-ok {
  margin-top: 4px;
  font-size: 14px;
  font-weight: 600;
  color: var(--vt-success);
}

.stats__health-breakdown {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 12px;
  min-width: 240px;
}

.stats__break-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.stats__break-head {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
}

.stats__break-label {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: var(--vt-text-secondary);
}

.stats__break-count {
  flex: none;
  font-size: 13px;
  font-weight: 600;
  color: var(--vt-text-primary);
}

.stats__break-empty {
  padding: 12px 0;
  font-size: 13px;
  color: var(--vt-text-tertiary);
}

.stats__health-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 16px;
}

.stats__health-disk {
  font-size: 12px;
  color: var(--vt-text-tertiary);
}

/* ── 环 + 图例卡（类别 / 评分） ── */
.stats__category,
.stats__rating-layout {
  display: flex;
  flex-wrap: wrap;
  gap: 24px;
  align-items: flex-start;
}

.stats__ring-wrap {
  position: relative;
  flex: 0 0 auto;
  width: 180px;
  height: 180px;
}

.stats__ring {
  width: 100%;
  height: 100%;
  border-radius: 50%;
}

.stats__ring-center {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}

.stats__ring-total {
  font-size: 22px;
  font-weight: 600;
  line-height: 1;
}

.stats__ring-label {
  margin-top: 4px;
  font-size: 12px;
  color: var(--vt-text-tertiary);
}

.stats__rating-empty {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  color: var(--vt-text-tertiary);
  text-align: center;
}

.stats__legend-grid {
  display: grid;
  flex: 1;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  align-content: start;
  min-width: 260px;
}

.stats__legend-card {
  padding: 19px 24px 20px;
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.stats__legend-row {
  display: flex;
  gap: 12px;
  align-items: center;
}

.stats__legend-left {
  display: flex;
  flex: 0 0 90px;
  gap: 6px;
  align-items: baseline;
}

.stats__legend-name {
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
}

.stats__legend-count {
  font-size: 13px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.stats__legend-right {
  display: flex;
  flex: 1;
  gap: 8px;
  align-items: center;
  min-width: 0;
}

.stats__legend-pct {
  flex: none;
  width: 48px;
  font-size: 12px;
  text-align: right;
}

/* ── 排行 ── */
.stats__rank-list,
.stats__bar-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.stats__rank-row {
  display: grid;
  grid-template-columns: 28px minmax(0, 140px) 1fr auto;
  gap: 10px;
  align-items: center;
  padding: 4px 6px;
  border-radius: 6px;
}

.stats__rank-row:hover {
  background: rgba(255, 255, 255, 0.04);
}

.stats__rank-num,
.stats__bar-rank {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.stats__rank-top {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  height: 22px;
  padding: 0 6px;
  font-weight: 700;
  color: var(--vt-warning);
  background: color-mix(in srgb, var(--vt-warning) 16%, transparent);
  border: 1px solid color-mix(in srgb, var(--vt-warning) 36%, transparent);
  border-radius: 3px;
}

.stats__rank-plain {
  color: var(--vt-text-tertiary);
}

.stats__rank-name {
  min-width: 0;
  overflow: hidden;
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stats__rank-bar {
  position: relative;
  display: flex;
  align-items: center;
}

.stats__rank-track {
  flex: 1;
  height: 16px;
  overflow: hidden;
  background: var(--vt-divider);
  border-radius: 7px;
}

.stats__rank-fill {
  display: block;
  height: 100%;
  border-radius: 7px;
  transition: width 0.6s ease;
}

.stats__rank-fill--primary {
  background: var(--vt-primary);
}

.stats__rank-inline {
  position: absolute;
  top: 50%;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  pointer-events: none;
  transform: translate(6px, -50%);
  opacity: 0.7;
}

.stats__rank-inline--inner {
  transform: translate(calc(-100% - 6px), -50%);
  color: #fff;
  opacity: 1;
}

.stats__rank-pct {
  width: 46px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  text-align: right;
  opacity: 0.45;
}

/* ── 大小分布 / 依赖 ── */
.stats__size-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.stats__size-row {
  display: grid;
  grid-template-columns: 100px 1fr auto;
  gap: 12px;
  align-items: center;
}

.stats__size-label {
  font-size: 13px;
  color: var(--vt-text-secondary);
}

.stats__size-count {
  min-width: 32px;
  padding: 0 6px;
  font-size: 12px;
  text-align: center;
  background: var(--vt-bg-hover);
  border-radius: var(--vt-radius-sm);
}

.stats__bar-row {
  display: grid;
  grid-template-columns: 28px minmax(0, 220px) 1fr auto auto;
  gap: 8px;
  align-items: center;
}

.stats__bar-name {
  min-width: 0;
  overflow: hidden;
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stats__bar-track {
  height: 10px;
  overflow: hidden;
  background: var(--vt-divider);
  border-radius: 7px;
}

.stats__bar-fill {
  display: block;
  height: 100%;
  background: var(--vt-primary);
  border-radius: 7px;
  transition: width 0.6s ease;
}

.stats__bar-count {
  min-width: 32px;
  padding: 0 6px;
  font-size: 12px;
  text-align: center;
  background: var(--vt-bg-hover);
  border-radius: var(--vt-radius-sm);
}

.stats__bar-pct {
  width: 54px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  text-align: right;
  white-space: nowrap;
  opacity: 0.45;
}

/* ── 标签 ── */
.stats__hint {
  margin-top: 8px;
  font-size: 12px;
  color: var(--vt-text-tertiary);
}

.stats__hint--top {
  margin: 0 0 10px;
}

.stats__tag-cloud {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.stats__tag-chip {
  display: inline-flex;
  align-items: center;
  padding: 4px 10px;
  color: #fff;
  border: 1px solid;
  border-radius: var(--vt-radius-sm);
}

.stats__divider {
  height: 1px;
  margin: 16px 0;
  background: var(--vt-divider);
}

.stats__tag-label {
  display: inline-flex;
  align-items: center;
  max-width: 140px;
  padding: 0 8px;
  overflow: hidden;
  font-size: 12px;
  color: #fff;
  text-overflow: ellipsis;
  white-space: nowrap;
  border-radius: var(--vt-radius-sm);
}

.stats__type-badge {
  display: inline-flex;
  align-items: center;
  padding: 0 8px;
  font-size: 12px;
  color: var(--vt-text-secondary);
  background: var(--vt-bg-hover);
  border-radius: var(--vt-radius-sm);
}

.stats__type-badge--dynamic {
  color: #fff;
  background: var(--vt-info);
}

/* ── 合集覆盖率 ── */
.stats__coverage {
  display: flex;
  flex-wrap: wrap;
  gap: 24px;
  align-items: flex-start;
}

.stats__coverage-circle {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  gap: 8px;
  align-items: center;
}

.stats__coverage-circle :deep(.n-progress) {
  width: 150px;
}

.stats__coverage-label {
  font-size: 12px;
  color: var(--vt-text-tertiary);
}

.stats__coverage-grid {
  display: grid;
  flex: 1;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  align-content: start;
  min-width: 260px;
}

.stats__stat-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 19px 24px 20px;
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.stats__stat-label {
  font-size: 12px;
  color: var(--vt-text-tertiary);
  white-space: nowrap;
}

.stats__stat-value {
  font-size: 16px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  line-height: 1.3;
}

.stats__stat-muted {
  font-size: 13px;
  font-weight: 400;
  color: var(--vt-text-tertiary);
}

.stats__stat-num {
  font-size: 20px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  line-height: 1.2;
}

/* ── 趋势图 ── */
.stats__chart-wrap {
  width: 100%;
}

.stats__chart {
  width: 100%;
  height: 360px;
}

.stats__chart-grid line {
  stroke: var(--vt-divider);
  stroke-width: 1;
}

.stats__chart-grid text {
  font-size: 11px;
  fill: var(--vt-text-tertiary);
}

.stats__chart-legend text {
  font-size: 12px;
  fill: var(--vt-text-secondary);
}

.stats__chart-month {
  font-size: 11px;
}

.stats__chart-line {
  fill: none;
  stroke-width: 2;
}

.stats__chart-line--new {
  stroke: #2080f0;
}

.stats__chart-line--cum {
  stroke: #18a058;
}

.stats__chart-area {
  fill: #18a058;
  opacity: 0.15;
}

.stats__chart-dot--new {
  fill: #2080f0;
}

.stats__chart-dot--cum {
  fill: #18a058;
}

.stats__timeline {
  max-height: 500px;
  overflow: auto;
}

/* ── 空态 ── */
.stats__empty {
  margin: var(--vt-space-4) 0;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-tertiary);
}

@media (max-width: 900px) {
  .stats__kpis {
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  }

  .stats__legend-grid,
  .stats__coverage-grid {
    grid-template-columns: 1fr;
  }
}
</style>
