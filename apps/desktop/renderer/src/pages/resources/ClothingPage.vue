<script setup lang="ts">
import { computed, h, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import {
  NButton,
  NDataTable,
  NIcon,
  NInput,
  NSelect,
  NTag,
  type DataTableColumns,
  type SelectOption
} from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import Panel from '../../components/common/Panel.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import Skeleton from '../../components/common/Skeleton.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import { useAppStore } from '../../stores/app'

/**
 * 服饰资源工作台（原版 clothing）。
 *
 * 视觉按 1.2.2 实测重做：
 * - 左侧 220px「服饰来源」侧栏（tree-item 34px、圆角 4px、非活动 opacity .72、
 *   活动项主色文字 + 主色 13% 背景）；
 * - 右侧缩略图网格 `auto-fit minmax(130px,1fr)`、gap 12px；
 * - 卡片圆角 8px、150px 黑底缩略图 + 渐变遮罩、来源徽章左上、创建者右上、
 *   名称压在底部渐变上；
 * - 保留表格视图切换。
 *
 * 原版这一页整页会员制，本仓本地全量开放（D-03），因此**不出现赞助入口
 * 或能力标签**。
 *
 * 数据层（服饰解析与索引）尚未实现，列表为空并用 EmptyState 说明。
 */

const { t } = useI18n()
const router = useRouter()
const appStore = useAppStore()

type ViewMode = 'card' | 'table'
type SourceKind = 'all' | 'var' | 'custom'

interface ClothingRow {
  id: string
  name: string
  creator: string
  varFile: string
  tags: string[]
  variantCount: number
  size: number
  thumbnailPath?: string
  source?: 'var' | 'custom'
}

const view = ref<ViewMode>('card')
const keyword = ref('')
const tagState = ref<'all' | 'user' | 'none'>('all')
const sourceKind = ref<SourceKind>('all')
const rows = ref<ClothingRow[]>([])
const selectedIds = ref<string[]>([])
const scanning = ref(false)
const scanned = ref(false)

const tagStateOptions = computed<SelectOption[]>(() => [
  { label: t('pages.clothing.allTags'), value: 'all' },
  { label: t('pages.clothing.onlyUserTags'), value: 'user' },
  { label: t('pages.clothing.noUserTags'), value: 'none' }
])

const hasRoot = computed(() => Boolean(appStore.activeGameRoot))

/** 来源侧栏：与原版 tree-item 结构一致（全部 / VAR 包 / 自定义）。 */
const sourceItems = computed(() => [
  { key: 'all' as const, label: t('pages.clothing.allClothing'), count: rows.value.length },
  {
    key: 'var' as const,
    label: t('navigation.items.varfile'),
    count: rows.value.filter((r) => (r.source ?? 'var') === 'var').length
  },
  {
    key: 'custom' as const,
    label: t('pages.clothing.byVar'),
    count: rows.value.filter((r) => r.source === 'custom').length
  }
])

const filtered = computed(() =>
  rows.value.filter((row) => {
    if (sourceKind.value !== 'all' && (row.source ?? 'var') !== sourceKind.value) return false
    if (keyword.value) {
      const kw = keyword.value.toLowerCase()
      const hit =
        row.name.toLowerCase().includes(kw) ||
        row.creator.toLowerCase().includes(kw) ||
        row.tags.some((tag) => tag.toLowerCase().includes(kw))
      if (!hit) return false
    }
    if (tagState.value === 'user' && row.tags.length === 0) return false
    if (tagState.value === 'none' && row.tags.length > 0) return false
    return true
  })
)

const totalVariants = computed(() => rows.value.reduce((sum, r) => sum + r.variantCount, 0))

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`
}

const columns = computed<DataTableColumns<ClothingRow>>(() => [
  { type: 'selection' },
  { title: t('pages.clothing.colName'), key: 'name', ellipsis: { tooltip: true } },
  { title: t('pages.clothing.colVar'), key: 'varFile', ellipsis: { tooltip: true } },
  {
    title: t('pages.clothing.colTags'),
    key: 'tags',
    width: 200,
    render: (row) =>
      row.tags.length === 0
        ? '—'
        : row.tags
            .slice(0, 3)
            .map((tag) =>
              h(NTag, { size: 'small', bordered: false, style: 'margin-right:4px' }, { default: () => tag })
            )
  },
  { title: t('pages.clothing.colVariants'), key: 'variantCount', width: 90 },
  {
    title: t('pages.clothing.colSize'),
    key: 'size',
    width: 100,
    render: (row) => formatBytes(row.size)
  }
])

async function rescan(): Promise<void> {
  scanning.value = true
  try {
    // 数据层待实现：服饰索引依赖 .vam 解析；此处保持空结果，不伪造条目。
    await new Promise((resolve) => setTimeout(resolve, 200))
    scanned.value = true
    rows.value = []
    selectedIds.value = []
  } finally {
    scanning.value = false
  }
}

function onSelectionChange(keys: (string | number)[]): void {
  selectedIds.value = keys.map(String)
}

function clearFilters(): void {
  keyword.value = ''
  tagState.value = 'all'
  sourceKind.value = 'all'
}
</script>

<template>
  <div class="clothing">
    <PageTitle :title="t('pages.clothing.title')" :subtitle="t('pages.clothing.subtitle')">
      <template #actions>
        <span class="clothing__meta">
          {{ t('pages.clothing.totalVariants') }}: {{ totalVariants }}
        </span>
      </template>
    </PageTitle>

    <div class="clothing__explorer">
      <!-- 服饰来源侧栏：原版 source-sidebar 220px，收进带边框卡片 -->
      <Panel class="clothing__source">
        <div class="clothing__source-inner">
        <div class="clothing__source-title">{{ t('pages.clothing.source') }}</div>
        <div class="clothing__tree">
          <button
            v-for="item in sourceItems"
            :key="item.key"
            type="button"
            class="clothing__tree-item"
            :class="{ 'clothing__tree-item--active': sourceKind === item.key }"
            @click="sourceKind = item.key"
          >
            <span class="clothing__tree-label">{{ item.label }}</span>
            <span class="clothing__tree-count vt-num">{{ item.count }}</span>
          </button>
        </div>

        <div class="clothing__source-title clothing__source-title--spaced">
          {{ t('pages.clothing.tagFilter') }}
        </div>
        <NSelect v-model:value="tagState" :options="tagStateOptions" size="small" />
        </div>
      </Panel>

      <!-- 主区：工具栏面板 + 结果面板 -->
      <section class="clothing__main">
        <Panel class="clothing__toolbar-panel">
        <div class="clothing__toolbar">
          <NInput
            v-model:value="keyword"
            :placeholder="t('pages.clothing.searchPlaceholder')"
            :input-props="{ 'aria-label': t('pages.clothing.searchPlaceholder') }"
            clearable
            size="small"
            class="clothing__search"
          />
          <NButton quaternary size="small" @click="clearFilters">
            {{ t('pages.clothing.clearFilters') }}
          </NButton>
          <div class="clothing__spacer" />
          <NButton
            size="small"
            secondary
            :aria-pressed="view === 'table'"
            @click="view = view === 'card' ? 'table' : 'card'"
          >
            {{ t('pages.clothing.tableView') }}
          </NButton>
          <NButton size="small" :loading="scanning" :disabled="!hasRoot" @click="rescan">
            {{ t('pages.clothing.rescan') }}
          </NButton>
        </div>
        </Panel>

        <Panel class="clothing__body" padded>
          <!-- 首次扫描中：骨架网格（原版 clothing-page-skeleton） -->
          <Skeleton v-if="scanning && rows.length === 0" variant="grid" :count="12" />

          <!-- 有数据 -->
          <template v-else-if="filtered.length > 0">
            <NDataTable
              v-if="view === 'table'"
              :columns="columns"
              :data="filtered"
              :row-key="(row: ClothingRow) => row.id"
              :checked-row-keys="selectedIds"
              size="small"
              :bordered="false"
              @update:checked-row-keys="onSelectionChange"
            />
            <div v-else class="clothing__grid">
              <article
                v-for="item in filtered"
                :key="item.id"
                class="clothing__card"
                tabindex="0"
              >
                <div class="clothing__thumb">
                  <img v-if="item.thumbnailPath" :src="item.thumbnailPath" :alt="item.name" loading="lazy" />
                  <span v-else class="clothing__thumb-empty">
                    <NIcon size="22"><AppIcon name="shirt" /></NIcon>
                  </span>
                  <!-- 来源徽章：VAR 蓝 / 自定义绿（原版实测色） -->
                  <span
                    class="clothing__source-badge"
                    :class="
                      (item.source ?? 'var') === 'var'
                        ? 'clothing__source-badge--var'
                        : 'clothing__source-badge--custom'
                    "
                  >
                    {{ (item.source ?? 'var') === 'var' ? 'VAR' : 'CUSTOM' }}
                  </span>
                  <span class="clothing__creator">{{ item.creator }}</span>
                  <span class="clothing__info">
                    <span class="clothing__name">{{ item.name }}</span>
                    <span v-if="item.variantCount > 1" class="clothing__variants">
                      {{ item.variantCount }}
                    </span>
                  </span>
                </div>
              </article>
            </div>
          </template>

          <EmptyState
            v-else-if="!hasRoot"
            :description="t('pages.start.noRoot')"
            :hint="t('pages.sweep.needRootHint')"
          >
            <template #action>
              <NButton type="primary" @click="router.push('/resources/libraryDir')">
                {{ t('pages.sweep.goLibrary') }}
              </NButton>
            </template>
          </EmptyState>

          <EmptyState
            v-else-if="rows.length > 0"
            :description="t('pages.clothing.noMatches')"
            :hint="t('pages.clothing.noMatchesHint')"
          >
            <template #action>
              <NButton secondary @click="clearFilters">{{ t('pages.clothing.clearFilters') }}</NButton>
            </template>
          </EmptyState>

          <EmptyState
            v-else
            :description="t('pages.clothing.noClothing')"
            :hint="t('pages.clothing.noClothingHint')"
          >
            <template #action>
              <NButton :loading="scanning" :disabled="!hasRoot" @click="rescan">
                {{ t('pages.clothing.rescan') }}
              </NButton>
            </template>
          </EmptyState>
        </Panel>

        <Panel class="clothing__footer">
          <div class="clothing__footer-inner">
          <span class="clothing__summary">
            {{
              selectedIds.length > 0
                ? t('pages.clothing.selected', { n: selectedIds.length })
                : scanned
                  ? t('pages.clothing.scannedCount', { n: rows.length })
                  : ''
            }}
          </span>
          <div class="clothing__footer-actions">
            <NButton size="small" :disabled="selectedIds.length === 0">
              {{ t('pages.clothing.editTags') }}
            </NButton>
            <NButton size="small" secondary :disabled="selectedIds.length === 0">
              {{ t('pages.clothing.addToFavorites') }}
            </NButton>
          </div>
          </div>
        </Panel>
      </section>
    </div>
  </div>
</template>

<style scoped>
.clothing {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
}

.clothing__meta,
.clothing__summary {
  font-size: var(--vt-font-size-md);
  font-variant-numeric: tabular-nums;
  color: var(--vt-text-tertiary);
}

/* 原版 clothing-explorer：横向 flex、主区左侧 padding 16px */
.clothing__explorer {
  display: flex;
  flex: 1;
  gap: var(--vt-space-3);
  min-height: 0;
  user-select: none;
}

/* 来源侧栏：原版 source-sidebar 220px，独立卡片 */
.clothing__source {
  flex: none;
  width: 220px;
}

.clothing__source-inner {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  padding: var(--vt-space-4);
}

.clothing__source-title {
  font-size: var(--vt-font-size-md);
  font-weight: 600;
  color: var(--vt-text-secondary);
}

.clothing__source-title--spaced {
  margin-top: var(--vt-space-2);
}

.clothing__tree {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-1);
}

/* 原版 tree-item：min-height 34px、圆角 4px、非活动 opacity .72 */
.clothing__tree-item {
  display: flex;
  gap: var(--vt-space-4);
  align-items: center;
  justify-content: space-between;
  min-height: 34px;
  padding: 0 10px;
  font: inherit;
  color: var(--vt-text-primary);
  text-align: left;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: var(--vt-radius-sm);
  opacity: 0.72;
  transition: opacity 0.15s ease, background-color 0.15s ease;
}

.clothing__tree-item:hover {
  opacity: 1;
  background: var(--vt-bg-hover);
}

.clothing__tree-item--active {
  color: var(--vt-primary-text);
  background: color-mix(in srgb, var(--vt-primary) 13%, transparent);
  opacity: 1;
}

.clothing__tree-label {
  overflow: hidden;
  font-size: var(--vt-font-size-lg);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.clothing__tree-count {
  flex-shrink: 0;
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-tertiary);
}

.clothing__tree-item--active .clothing__tree-count {
  color: inherit;
}

.clothing__main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-3);
  min-width: 0;
  min-height: 0;
}

.clothing__toolbar-panel {
  flex: none;
}

.clothing__toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-2);
  align-items: center;
  padding: var(--vt-space-3) var(--vt-space-4);
}

.clothing__search {
  width: 220px; /* 原版实测 max-width: 220px */
  max-width: 100%;
}

.clothing__spacer {
  flex: 1;
}

.clothing__body {
  flex: 1;
  overflow: auto;
}

/* 原版 clothing-grid：auto-fit minmax(130px,1fr)、gap 12px */
.clothing__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
  grid-auto-rows: min-content;
  gap: var(--vt-space-3);
  min-height: 120px;
}

/* 原版 clothing-card：圆角 8px、悬停阴影 */
.clothing__card {
  min-width: 0;
  overflow: hidden;
  cursor: pointer;
  border-radius: var(--vt-radius-lg);
  transition: box-shadow 0.25s ease, transform 0.25s ease;
}

.clothing__card:hover {
  box-shadow: var(--vt-shadow-md);
}

.clothing__card:focus-visible {
  outline: 2px solid var(--vt-primary);
  outline-offset: 2px;
}

/* 缩略图：150px 高、黑底、渐变叠层（原版 ::after soft-light） */
.clothing__thumb {
  position: relative;
  width: 100%;
  height: 150px;
  overflow: hidden;
  background: #000;
  border-radius: var(--vt-radius-lg);
}

.clothing__thumb::after {
  position: absolute;
  inset: 0;
  content: '';
  background:
    linear-gradient(135deg, rgb(255 255 255 / 16%) 0%, transparent 46%),
    linear-gradient(315deg, rgb(8 10 20 / 22%) 0%, transparent 58%);
  mix-blend-mode: soft-light;
  opacity: 0.85;
  pointer-events: none;
}

.clothing__thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.clothing__thumb-empty {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: rgb(255 255 255 / 50%);
}

/* 来源徽章：左上（原版 source-badge，10px/600） */
.clothing__source-badge {
  position: absolute;
  top: 6px;
  left: 8px;
  z-index: 3;
  padding: 2px 6px;
  font-size: 10px;
  font-weight: 600;
  color: #fff;
  border-radius: var(--vt-radius-sm);
}

.clothing__source-badge--var {
  background: rgb(32 128 240 / 85%);
}

.clothing__source-badge--custom {
  background: rgb(24 160 88 / 85%);
}

/* 创建者：右上（原版 clothing-creator-top） */
.clothing__creator {
  position: absolute;
  top: 6px;
  right: 8px;
  z-index: 3;
  max-width: 80px;
  padding: 4px 8px;
  overflow: hidden;
  font-size: var(--vt-font-size-2xs);
  color: rgb(255 255 255 / 90%);
  text-overflow: ellipsis;
  white-space: nowrap;
  background: linear-gradient(rgb(0 0 0 / 70%), rgb(0 0 0 / 30%));
  border-radius: var(--vt-radius-sm);
}

/* 名称：压底部渐变（原版 clothing-info） */
.clothing__info {
  position: absolute;
  bottom: 0;
  z-index: 2;
  display: flex;
  gap: var(--vt-space-1);
  align-items: flex-end;
  justify-content: space-between;
  box-sizing: border-box;
  width: 100%;
  padding: 8px 8px 8px 12px;
  background: linear-gradient(rgb(0 0 0 / 0%), rgb(0 0 0 / 60%));
}

.clothing__name {
  overflow: hidden;
  font-size: var(--vt-font-size-lg);
  font-weight: 500;
  line-height: 1.2;
  color: #fff;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.clothing__variants {
  flex-shrink: 0;
  padding: 0 5px;
  font-size: var(--vt-font-size-xs);
  font-variant-numeric: tabular-nums;
  line-height: 16px;
  color: #fff;
  background: rgb(0 0 0 / 55%);
  border-radius: var(--vt-radius-sm);
}

.clothing__footer {
  flex: none;
}

.clothing__footer-inner {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
  min-height: var(--vt-footer-bar-height);
  padding: var(--vt-space-2) var(--vt-space-4);
}

.clothing__footer-actions {
  display: flex;
  gap: var(--vt-space-2);
}

@media (max-width: 900px) {
  .clothing__source {
    display: none;
  }

  .clothing__main {
    padding-left: 0;
  }
}
</style>
