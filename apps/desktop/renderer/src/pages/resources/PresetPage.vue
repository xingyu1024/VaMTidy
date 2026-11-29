<script setup lang="ts">
import { computed, h, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import {
  NButton,
  NCheckbox,
  NDataTable,
  NIcon,
  NInput,
  NPagination,
  NTag,
  useMessage,
  type DataTableColumns
} from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import Panel from '../../components/common/Panel.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import Skeleton from '../../components/common/Skeleton.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import { useAppStore } from '../../stores/app'
import { api } from '../../api'
import {
  findMissingDependencies,
  presetTypeFromPath
} from '../../utils/preset-dependencies'
import type { DepParseResult, DependencyScanMode, DependencySession } from '@vamtidy/contracts'

/**
 * 游戏预设工作台（原版 preset）。
 *
 * 视觉按 1.2.2 实测重做：
 * - 左栏 200px 类型侧栏（type-item 38px、圆角 4px、活动主色 + 13% 背景）；
 * - 搜索框为胶囊（圆角 16px、宽 280px）；
 * - 主体为预设卡片网格 `repeat(6, minmax(120px,1fr))`、gap `20px 16px`，
 *   ≤1500px 降 5 列、≤1200px 降 4 列；缩略图方形、类型标签右上（backdrop blur）、
 *   元信息 padding 9px；
 * - 保留表格视图（对齐原版 preset-table-view）。
 *
 * 原版这一页整体是会员功能，本仓本地全量开放（D-03），因此**不出现任何
 * 赞助入口、锁标或报价**。
 *
 * 数据层扫描 Saves/Presets 与 Saves/Scenes，并通过既有胶囊通道解析依赖。
 */

const { t } = useI18n()
const router = useRouter()
const message = useMessage()
const appStore = useAppStore()

interface PresetRow {
  id: string
  name: string
  type: 'looks' | 'general'
  packageFile: string | null
  mtime: number
  size: number
  missingDeps: number
  depMode?: DependencyScanMode
  depError?: string
  thumbnailPath?: string
}

const rows = ref<PresetRow[]>([])
const selectedIds = ref<string[]>([])
const keyword = ref('')
const typeFilter = ref<'all' | 'looks' | 'general'>('all')
const onlyMissing = ref(false)
const scanning = ref(false)
const scanned = ref(false)
const view = ref<'card' | 'table'>('card')

/** 左栏分类：全部 / 人物外观 / 通用预设，数量按当前数据计算。 */
const categories = computed(() => [
  { key: 'all' as const, label: t('pages.preset.typeAll'), count: rows.value.length },
  {
    key: 'looks' as const,
    label: t('pages.preset.typeLooks'),
    count: rows.value.filter((r) => r.type === 'looks').length
  },
  {
    key: 'general' as const,
    label: t('pages.preset.typeGeneral'),
    count: rows.value.filter((r) => r.type === 'general').length
  }
])

const filtered = computed(() =>
  rows.value.filter((row) => {
    if (typeFilter.value !== 'all' && row.type !== typeFilter.value) return false
    if (onlyMissing.value && row.missingDeps === 0) return false
    if (keyword.value && !row.name.toLowerCase().includes(keyword.value.toLowerCase())) return false
    return true
  })
)

// 原版底部分页（20/页）
const page = ref(1)
const pageSize = ref(20)
const paged = computed(() =>
  filtered.value.slice((page.value - 1) * pageSize.value, page.value * pageSize.value)
)
watch([keyword, typeFilter, onlyMissing, rows], () => {
  page.value = 1
})

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`
}

function typeLabel(type: PresetRow['type']): string {
  return type === 'looks' ? t('pages.preset.typeLooks') : t('pages.preset.typeGeneral')
}

const columns = computed<DataTableColumns<PresetRow>>(() => [
  { type: 'selection' },
  { title: t('pages.preset.colName'), key: 'name', ellipsis: { tooltip: true } },
  {
    title: t('pages.preset.colDeps'),
    key: 'missingDeps',
    width: 120,
    render: (row) => {
      if (row.depError) {
        return h(
          NTag,
          { size: 'small', type: 'error', bordered: false },
          {
            default: () => t('pages.preset.depsError'),
            title: () => row.depError
          }
        )
      }
      if (row.depMode === 'off') {
        return h(
          NTag,
          { size: 'small', bordered: false },
          { default: () => t('pages.preset.depsOff') }
        )
      }
      return row.missingDeps > 0
        ? h(
            NTag,
            { size: 'small', type: 'warning', bordered: false },
            { default: () => t('pages.preset.depsMissing', { n: row.missingDeps }) }
          )
        : h(
            NTag,
            { size: 'small', type: 'success', bordered: false },
            { default: () => t('pages.preset.depsOk') }
          )
    }
  },
  {
    title: t('pages.preset.colSize'),
    key: 'size',
    width: 100,
    render: (row) => formatBytes(row.size)
  }
])

async function mapConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  mapper: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let cursor = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (cursor < items.length) {
        const index = cursor++
        results[index] = await mapper(items[index])
      }
    })
  )
  return results
}

async function filesUnder(dir: string, extensions: string[]): Promise<string[]> {
  const exists = (await api.fs.exists(dir)) as boolean
  if (!exists) return []
  return (await api.fs.getAllFiles(dir, extensions)) as string[]
}

async function rescan(): Promise<void> {
  const root = appStore.activeGameRoot
  if (!root) {
    message.warning(t('pages.start.noRoot'))
    return
  }
  scanning.value = true
  rows.value = []
  selectedIds.value = []
  let session: DependencySession | null = null
  try {
    const [presetFiles, installedVarFiles] = await Promise.all([
      Promise.all([
        filesUnder(`${root}/Saves/Presets`, ['.vap']),
        filesUnder(`${root}/Saves/Scenes`, ['.json'])
      ]).then((groups) => groups.flat()),
      filesUnder(`${root}/AddonPackages`, ['.var'])
    ])
    const details = await mapConcurrent(presetFiles, 3, async (file) => ({
      file,
      size: (await api.fs.filesize(file)) as number,
      mtime: (await api.fs.mtime(file)) as number
    }))
    const begun = (await api.capsule.presetDepsBegin(presetFiles)) as DependencySession
    session = begun
    const sessionId = begun.sessionId
    const parsed = new Map<string, DepParseResult>()
    const errors = new Map<string, string>()
    await mapConcurrent(presetFiles, 3, async (file) => {
      try {
        const result = (await api.capsule.presetDepsGet(
          sessionId,
          file
        )) as DepParseResult
        parsed.set(file, result)
      } catch (error) {
        errors.set(file, error instanceof Error ? error.message : String(error))
      }
    })

    if (appStore.activeGameRoot !== root) return
    rows.value = details
      .map(({ file, size, mtime }) => {
        const result = parsed.get(file)
        return {
          id: file,
          name: file.replace(/\\/g, '/').split('/').pop()?.replace(/\.(vap|json)$/i, '') ?? file,
          type: presetTypeFromPath(file),
          packageFile: null,
          mtime,
          size,
          missingDeps: result
            ? findMissingDependencies(result.dependencies, installedVarFiles).length
            : 0,
          depMode: result?.mode,
          depError: errors.get(file)
        }
      })
      .sort((a, b) => b.mtime - a.mtime)
    scanned.value = true
    if (errors.size > 0) {
      message.warning(t('pages.preset.scanPartial', { n: errors.size }))
    }
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    if (session) await api.capsule.presetDepsEnd(session.sessionId).catch(() => undefined)
    scanning.value = false
  }
}

onMounted(() => {
  if (appStore.activeGameRoot) void rescan()
})

watch(
  () => appStore.activeGameRoot,
  (next, previous) => {
    rows.value = []
    selectedIds.value = []
    scanned.value = false
    if (next && next !== previous) void rescan()
  }
)

function onSelectionChange(keys: (string | number)[]): void {
  selectedIds.value = keys.map(String)
}
</script>

<template>
  <div class="preset">
    <PageTitle :title="t('pages.preset.title')" />

    <div class="preset__workbench">
      <!-- 类型侧栏：原版 mock-sidebar 200px / type-item 38px -->
      <Panel class="preset__sidebar">
        <div class="preset__sidebar-inner">
        <h3 class="preset__sidebar-title">{{ t('pages.preset.myPresets') }}</h3>
        <div class="preset__type-list">
          <button
            v-for="cat in categories"
            :key="cat.key"
            type="button"
            class="preset__type-item"
            :class="{ 'preset__type-item--active': typeFilter === cat.key }"
            @click="typeFilter = cat.key"
          >
            <span class="preset__type-label">{{ cat.label }}</span>
            <span class="preset__type-count vt-num">{{ cat.count }}</span>
          </button>
        </div>

        <h3 class="preset__sidebar-title preset__sidebar-title--spaced">
          {{ t('pages.preset.gameDir') }}
        </h3>
        <p class="preset__game-path">{{ appStore.activeGameRoot || '—' }}</p>

        <NButton
          class="preset__rescan"
          size="small"
          secondary
          :loading="scanning"
          :disabled="!appStore.activeGameRoot"
          @click="rescan"
        >
          {{ t('pages.preset.rescan') }}
        </NButton>
        </div>
      </Panel>

      <!-- 主区 -->
      <section class="preset__main">
        <Panel class="preset__toolbar-panel">
        <div class="preset__toolbar">
          <NInput
            v-model:value="keyword"
            :placeholder="t('pages.preset.searchPlaceholder')"
            :input-props="{ 'aria-label': t('pages.preset.searchPlaceholder') }"
            clearable
            class="preset__search"
          />
          <NCheckbox v-model:checked="onlyMissing">{{ t('pages.preset.onlyMissing') }}</NCheckbox>
          <div class="preset__spacer" />
          <span class="preset__sort">{{ t('pages.preset.sortCreated') }} ↓</span>
          <NButton
            size="small"
            secondary
            :aria-pressed="view === 'table'"
            @click="view = view === 'card' ? 'table' : 'card'"
          >
            {{ t('pages.clothing.tableView') }}
          </NButton>
        </div>

        </Panel>

        <Panel class="preset__body" padded>
          <!-- 首次扫描中：骨架卡片网格 -->
          <Skeleton v-if="scanning && rows.length === 0" variant="grid" :count="12" />

          <template v-else-if="filtered.length > 0">
            <NDataTable
              v-if="view === 'table'"
              :columns="columns"
              :data="paged"
              :row-key="(row: PresetRow) => row.id"
              :checked-row-keys="selectedIds"
              size="small"
              :bordered="false"
              @update:checked-row-keys="onSelectionChange"
            />
            <!-- 预设卡片网格：6 列 / 5 列 / 4 列三级断点 -->
            <div v-else class="preset__grid">
              <article
                v-for="item in paged"
                :key="item.id"
                class="preset__card"
                tabindex="0"
              >
                <div class="preset__thumb">
                  <img
                    v-if="item.thumbnailPath"
                    :src="item.thumbnailPath"
                    :alt="item.name"
                    loading="lazy"
                  />
                  <span v-else class="preset__thumb-empty">
                    <NIcon size="22"><AppIcon name="preset" /></NIcon>
                  </span>
                  <span class="preset__thumb-type">{{ typeLabel(item.type) }}</span>
                </div>
                <div class="preset__card-meta">
                  <span class="preset__card-name">{{ item.name }}</span>
                  <span class="preset__card-detail">
                    <span>{{ formatBytes(item.size) }}</span>
                    <span v-if="item.missingDeps > 0" class="preset__card-warn">
                      {{ t('pages.preset.depsMissing', { n: item.missingDeps }) }}
                    </span>
                    <span v-else-if="item.depError" class="preset__card-warn" :title="item.depError">
                      {{ t('pages.preset.depsError') }}
                    </span>
                    <span v-else-if="item.depMode === 'off'">
                      {{ t('pages.preset.depsOff') }}
                    </span>
                  </span>
                </div>
              </article>
            </div>
          </template>

          <EmptyState
            v-else-if="!appStore.activeGameRoot"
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
            v-else
            :description="t('pages.preset.noPresets')"
            :hint="t('pages.preset.noPresetsHint')"
          >
            <template #action>
              <NButton secondary :loading="scanning" @click="rescan">
                {{ t('pages.preset.rescan') }}
              </NButton>
            </template>
          </EmptyState>
        </Panel>

        <Panel class="preset__footer">
        <div class="preset__footer-inner">
          <span class="preset__summary">
            {{
              selectedIds.length > 0
                ? t('pages.preset.selectedSummary', { n: selectedIds.length })
                : t('pages.preset.noSelection')
            }}
          </span>
          <NPagination
            v-if="filtered.length > 0"
            v-model:page="page"
            v-model:page-size="pageSize"
            :item-count="filtered.length"
            :page-sizes="[20, 50, 100]"
            show-size-picker
            size="small"
            class="preset__pager"
          />
          <div class="preset__footer-actions">
            <NButton size="small" :disabled="selectedIds.length === 0">
              {{ t('pages.preset.export') }}
            </NButton>
            <NButton size="small" secondary :disabled="selectedIds.length === 0">
              {{ t('pages.preset.deletePreset') }}
            </NButton>
          </div>
        </div>
        </Panel>
      </section>
    </div>
  </div>
</template>

<style scoped>
.preset {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
}

/* 原版 mock-workbench：横向 flex、gap 20px */
.preset__workbench {
  display: flex;
  flex: 1;
  gap: var(--vt-space-3);
  min-height: 0;
}

/* 类型侧栏：原版 mock-sidebar 200px，独立卡片 */
.preset__sidebar {
  flex: 0 0 200px;
  width: 200px;
  overflow: auto;
}

.preset__sidebar-inner {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-1);
  padding: var(--vt-space-4);
}

.preset__sidebar-title {
  margin: 0 0 var(--vt-space-1);
  font-size: var(--vt-font-size-md);
  font-weight: 600;
  color: var(--vt-text-tertiary);
}

.preset__sidebar-title--spaced {
  margin-top: var(--vt-space-5);
}

/* 原版 type-list：gap 2px */
.preset__type-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

/* 原版 type-item：min-height 38px、padding 0 12px、圆角 4px、非活动 opacity .72 */
.preset__type-item {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  justify-content: space-between;
  min-height: 38px;
  padding: 0 var(--vt-space-3);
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

.preset__type-item:hover {
  opacity: 1;
  background: var(--vt-bg-hover);
}

.preset__type-item--active {
  color: var(--vt-primary-text);
  background: color-mix(in srgb, var(--vt-primary) 13%, transparent);
  opacity: 1;
}

.preset__type-label {
  overflow: hidden;
  font-size: var(--vt-font-size-lg);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preset__type-count {
  flex-shrink: 0;
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-tertiary);
}

.preset__type-item--active .preset__type-count {
  color: inherit;
}

.preset__game-path {
  margin: 0 0 var(--vt-space-3);
  overflow: hidden;
  font-family: var(--vt-font-mono);
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preset__rescan {
  align-self: flex-start;
}

.preset__main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-3);
  min-width: 0;
  min-height: 0;
}

.preset__toolbar-panel {
  flex: none;
}

.preset__toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-3);
  align-items: center;
  padding: var(--vt-space-3) var(--vt-space-4);
}

/* 原版预设搜索框：胶囊圆角 16px、宽 280px */
.preset__search {
  width: 280px;
  max-width: 100%;
}

.preset__search :deep(.n-input) {
  border-radius: var(--vt-radius-pill);
}

.preset__spacer {
  flex: 1;
}

.preset__sort {
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-tertiary);
}

.preset__body {
  flex: 1;
  overflow: auto;
}

/* 原版 preset-card-grid：6 列、gap 20px 16px */
.preset__grid {
  display: grid;
  grid-template-columns: repeat(6, minmax(120px, 1fr));
  gap: 20px 16px;
}

/* 原版 mock-preset-card */
.preset__card {
  min-width: 0;
  overflow: hidden;
  cursor: pointer;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
  transition: box-shadow 0.2s ease;
}

.preset__card:hover {
  box-shadow: var(--vt-shadow-md);
}

.preset__card:focus-visible {
  outline: 2px solid var(--vt-primary);
  outline-offset: 2px;
}

/* 原版 mock-thumbnail：padding-top 100%、圆角 4px 4px 0 0 */
.preset__thumb {
  position: relative;
  width: 100%;
  padding-top: 100%;
  overflow: hidden;
  background: #000;
  border-radius: var(--vt-radius-sm) var(--vt-radius-sm) 0 0;
}

.preset__thumb::after {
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

.preset__thumb img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.preset__thumb-empty {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: rgb(255 255 255 / 45%);
}

/* 类型标签：右上、半透明底 + backdrop blur（原版 mock-type-tag） */
.preset__thumb-type {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 3;
  padding: 2px 6px;
  font-size: var(--vt-font-size-xs);
  color: #fff;
  background: rgb(20 20 24 / 55%);
  border-radius: var(--vt-radius-sm);
  backdrop-filter: blur(4px);
}

/* 原版 mock-card-meta：padding 9px、gap 5px */
.preset__card-meta {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 9px;
}

.preset__card-name {
  overflow: hidden;
  font-size: var(--vt-font-size-md);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 原版 mock-card-detail：12px、opacity .5 */
.preset__card-detail {
  display: flex;
  gap: 5px;
  align-items: center;
  overflow: hidden;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-primary);
  white-space: nowrap;
  opacity: 0.5;
}

.preset__card-warn {
  color: var(--vt-warning);
  opacity: 1;
}

.preset__footer {
  flex: none;
}

.preset__footer-inner {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
  min-height: var(--vt-footer-bar-height);
  padding: var(--vt-space-2) var(--vt-space-4);
}

.preset__summary {
  font-size: var(--vt-font-size-md);
  color: var(--vt-text-secondary);
}

.preset__footer-actions {
  display: flex;
  gap: var(--vt-space-2);
}

@media (max-width: 1500px) {
  .preset__grid {
    grid-template-columns: repeat(5, minmax(110px, 1fr));
  }
}

@media (max-width: 1200px) {
  .preset__grid {
    grid-template-columns: repeat(4, minmax(110px, 1fr));
  }
}

@media (max-width: 900px) {
  .preset__sidebar {
    display: none;
  }
}
</style>
