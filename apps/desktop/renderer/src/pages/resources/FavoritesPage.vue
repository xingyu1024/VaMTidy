<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NIcon, NInput, NPagination, NSelect, useMessage } from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import Panel from '../../components/common/Panel.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import Skeleton from '../../components/common/Skeleton.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import VarDetailDrawer, {
  type VarRow as DrawerVarRow
} from '../../components/var/VarDetailDrawer.vue'
import { useAppStore } from '../../stores/app'
import { api } from '../../api'
import {
  queryDependentsOf,
  queryPackageDependencies,
  queryPackages,
  stemOf,
  type PackageRecord
} from '../../db/repositories'
import { formatBytes } from '../../utils/format'
import { LruCache } from '../../utils/lru-cache'
import { joinRoot } from '../../utils/path'

/**
 * 收藏和隐藏（读取 AddonPackagesFilePrefs 下的 .fav / .hide / .prefs）。
 *
 * 版面按 1.2.2 实测 DOM 重排（2026-11-30）：标题行（标题 + 库根下拉 200px +
 * 管理）→「筛选收藏隐藏」多选下拉 → 结果卡（左侧「总数 N」+ 右侧分页
 * 与 60/页选择器）→ 行列表。
 *
 * 数据是真实引用文件；删除走 `fs.deleteFile`（路径经主进程 path-guard），
 * 只删引用文件不动 VAR 本体。
 */

const { t } = useI18n()
const appStore = useAppStore()
const message = useMessage()

interface PrefFile {
  filePath: string
  fileName: string
  mtime: number
  size: number
}

type PrefKind = 'fav' | 'hide' | 'pref'

const loading = ref(false)
const items = ref<PrefFile[]>([])
const kinds = ref<PrefKind[]>([])
const selected = ref<Set<string>>(new Set())
const managing = ref(false)
const page = ref(1)
const pageSize = ref(60)
/** 原版头卡第二行有「跳至」输入（40×28）。 */

const prefsDir = computed(() =>
  appStore.activeGameRoot ? joinRoot(appStore.activeGameRoot, 'AddonPackagesFilePrefs') : ''
)

const hasRoot = computed(() => Boolean(appStore.activeGameRoot))

const kindOptions = computed(() => [
  { label: t('pages.favorites.favFilter'), value: 'fav' },
  { label: t('pages.favorites.hideFilter'), value: 'hide' },
  { label: t('pages.favorites.prefFilter'), value: 'pref' }
])

function kindOf(item: PrefFile): PrefKind {
  const name = item.fileName.toLowerCase()
  if (name.endsWith('.hide')) return 'hide'
  if (name.endsWith('.prefs')) return 'pref'
  return 'fav'
}

function kindLabel(kind: PrefKind): string {
  return kind === 'hide'
    ? t('pages.favorites.kindHide')
    : kind === 'pref'
      ? t('pages.favorites.kindPref')
      : t('pages.favorites.kindFav')
}

const filtered = computed(() =>
  kinds.value.length === 0
    ? items.value
    : items.value.filter((item) => kinds.value.includes(kindOf(item)))
)

/** VAR 详情抽屉（原版收藏页也有 `VAR 文件详情` 480 抽屉）。 */
const detailOpen = ref(false)
const detailRow = ref<DrawerVarRow | null>(null)
const detailDeps = ref<string[]>([])
const detailDependents = ref<string[]>([])
const detailDepsLoading = ref(false)
const detailThumb = ref<string | undefined>(undefined)

/** `.fav` / `.hide` 文件名 → 对应 VAR 文件名；`.prefs` 返回 null。 */
function varFileNameOf(item: PrefFile): string | null {
  const name = item.fileName
  const lower = name.toLowerCase()
  if (lower.endsWith('.fav')) return name.slice(0, -4)
  if (lower.endsWith('.hide')) return name.slice(0, -5)
  return null
}

function toDrawerRow(record: PackageRecord): DrawerVarRow {
  return {
    creator: record.creator,
    packageName: record.packageName,
    version: record.version,
    isLatest: record.isLatest,
    filePath: record.filePath,
    fileName: record.fileName,
    size: record.size,
    mtime: record.mtime,
    contentTypes: record.contentTypes,
    isSymlink: false,
    isAddon: true,
    category: record.category,
    categoryList: record.categoryList ?? (record.category ? [record.category] : []),
    dependenciesCount: record.dependenciesCount,
    requiredBy: record.requiredBy,
    createTime: record.createTime,
    parsingStatus: record.parsingStatus
  }
}

async function openDetail(item: PrefFile): Promise<void> {
  const fileName = varFileNameOf(item)
  const root = appStore.activeGameRoot
  if (!fileName || !root) return
  try {
    const records = await queryPackages(root, { requiredBy: false, sorted: false })
    const record = records.find((row) => row.fileName.toLowerCase() === fileName.toLowerCase())
    if (!record) {
      message.warning(t('pages.favorites.detailMissing'))
      return
    }
    detailRow.value = toDrawerRow(record)
    detailThumb.value = thumbOf(item)
    detailDeps.value = []
    detailDependents.value = []
    detailOpen.value = true
    detailDepsLoading.value = true
    try {
      const map = await queryPackageDependencies([record.fileName])
      detailDeps.value = map.get(stemOf(record.fileName)) ?? []
      detailDependents.value = await queryDependentsOf(record.fileName)
    } finally {
      detailDepsLoading.value = false
    }
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

const pageJump = ref<number | null>(1)
const pageCount = computed(() => Math.max(1, Math.ceil(filtered.value.length / pageSize.value)))

function jumpToPage(value: number | null): void {
  if (!value || !Number.isFinite(value)) return
  page.value = Math.min(Math.max(1, Math.round(value)), pageCount.value)
}

watch([page, pageCount], () => {
  pageJump.value = page.value
})

const paged = computed(() => {
  const start = (page.value - 1) * pageSize.value
  return filtered.value.slice(start, start + pageSize.value)
})

let loadSeq = 0

async function load(): Promise<void> {
  const seq = ++loadSeq
  if (!prefsDir.value) {
    items.value = []
    loading.value = false
    return
  }
  loading.value = true
  selected.value = new Set()
  managing.value = false
  try {
    const list = (await api.pref.allList(prefsDir.value)) as PrefFile[]
    if (seq !== loadSeq) return
    items.value = list
    page.value = 1
    void loadThumbnails()
  } catch {
    if (seq === loadSeq) items.value = []
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

/**
 * 引用文件缩略图。
 *
 * 主进程从 `.fav`/`.hide` 路径反推包内缩略图（`pref.getThumbnail`）；
 * 按当前页并发 4 拉取，翻页再补当前页——4k 库全量拉会把 IPC 压爆。
 *
 * 缓存是**定长 LRU**（性能计划 P3）：原先是只增不减的 Record，
 * 翻遍 4k 库后所有 base64 常驻内存。容量取 6 页（120），与 VarFilePage 同口径。
 * 空字符串也缓存，避免对无图条目反复请求。
 */
const THUMB_CAPACITY = 120
const thumbs = new LruCache<string, string>(THUMB_CAPACITY)
const thumbsVersion = ref(0)
const THUMB_CONCURRENCY = 4
const thumbPending = new Set<string>()

async function loadThumbnails(): Promise<void> {
  const targets = paged.value.filter(
    (item) => !thumbs.has(item.filePath) && !thumbPending.has(item.filePath)
  )
  if (targets.length === 0) return
  for (const item of targets) thumbPending.add(item.filePath)
  let index = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const current = targets[index]
      index += 1
      if (!current) return
      let value: string
      try {
        const result = (await api.pref.thumbnail(current.filePath)) as {
          base64: string
          mime: string
        } | null
        value = result ? `data:${result.mime};base64,${result.base64}` : ''
      } catch {
        value = ''
      }
      thumbs.set(current.filePath, value)
      thumbPending.delete(current.filePath)
      thumbsVersion.value += 1
    }
  }
  await Promise.all(Array.from({ length: Math.min(THUMB_CONCURRENCY, targets.length) }, worker))
}

/** 翻页 / 筛选变化时补齐当前页缩略图。 */
watch([page, pageSize, kinds], () => {
  void loadThumbnails()
})

function thumbOf(item: PrefFile): string {
  void thumbsVersion.value
  return thumbs.get(item.filePath) ?? ''
}

/** 原版「全选」：勾选当前筛选结果的全部引用文件（再点一次清空）。 */
function toggleAllVisible(): void {
  const visible = filtered.value.map((item) => item.filePath)
  const allSelected = visible.length > 0 && visible.every((path) => selected.value.has(path))
  selected.value = allSelected ? new Set() : new Set(visible)
  managing.value = selected.value.size > 0
}

function toggleRow(filePath: string): void {
  const next = new Set(selected.value)
  if (next.has(filePath)) next.delete(filePath)
  else next.add(filePath)
  selected.value = next
}

/** 删除所选引用文件（只删 .fav/.hide/.prefs，不动 VAR 本体）。 */
async function deleteSelected(): Promise<void> {
  if (selected.value.size === 0) return
  const paths = [...selected.value]
  try {
    const ok = await api.fs.deleteFiles(paths)
    if (!ok) {
      message.warning(t('pages.favorites.deletePartial'))
    } else {
      message.success(t('pages.favorites.deleted', { n: paths.length }))
    }
    selected.value = new Set()
    managing.value = false
    await load()
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  }
}

async function openPrefsDir(): Promise<void> {
  if (!prefsDir.value) return
  await api.pref.openDir(prefsDir.value).catch((error: unknown) => {
    message.error(error instanceof Error ? error.message : String(error))
  })
}

onMounted(load)
watch(prefsDir, (next, prev) => {
  if (next === prev) return
  thumbs.clear()
  thumbsVersion.value += 1
  void load()
})
</script>

<template>
  <section class="fav">
    <header class="fav__top">
      <PageTitle :title="t('pages.favorites.title')" />
      <NSelect
        :value="appStore.activeGameRoot"
        class="fav__root"
        size="medium"
        :options="appStore.gameRoots.map((path) => ({ label: path, value: path }))"
        :placeholder="t('pages.start.noRoot')"
        :disabled="appStore.gameRoots.length === 0"
        @update:value="(path: string) => appStore.setActiveRoot(path)"
      />
      <!-- 原版「管理」= 打开 AddonPackagesFilePrefs 目录 -->
      <NButton size="medium" :disabled="!hasRoot" @click="openPrefsDir">
        {{ t('pages.favorites.manage') }}
      </NButton>
    </header>

    <!-- 原版筛选行：200×34 多选下拉，占位「筛选收藏隐藏」 -->
    <div class="fav__filters">
      <NSelect
        :value="kinds"
        multiple
        class="fav__filter-select"
        :options="kindOptions"
        :placeholder="t('pages.favorites.filterLabel')"
        :aria-label="t('pages.favorites.filterLabel')"
        @update:value="
          (value: PrefKind[]) => {
            kinds = value
            page = 1
          }
        "
      />
    </div>

    <Panel class="fav__card">
      <!-- 头卡（原版 66 高）：左「总数 N」，右 分页 + 「60 / 页」+「跳至」输入 -->
      <div class="fav__head">
        <span class="fav__total">{{ t('pages.favorites.total', { n: filtered.length }) }}</span>
        <div class="fav__head-actions">
          <!-- 原版空态下头卡只有分页：管理动作仅在有条目时出现 -->
          <NButton v-if="filtered.length > 0" size="small" secondary @click="toggleAllVisible">
            {{ t('common.selectAll') }}
          </NButton>
          <NButton
            v-if="managing || selected.size > 0"
            size="small"
            :disabled="selected.size === 0"
            @click="deleteSelected"
          >
            {{ t('common.delete') }}
          </NButton>
          <NPagination
            v-model:page="page"
            v-model:page-size="pageSize"
            :item-count="filtered.length"
            :page-sizes="[20, 60, 100]"
            :page-slot="7"
            show-size-picker
            size="small"
            class="fav__pager"
          />
          <span class="fav__jump">
            {{ t('pages.favorites.jumpTo') }}
            <NInput
              :value="pageJump === null ? '' : String(pageJump)"
              size="small"
              class="fav__jump-input"
              :aria-label="t('pages.favorites.jumpTo')"
              @update:value="(raw: string) => jumpToPage(Number(raw) || null)"
            />
          </span>
        </div>
      </div>

      <div class="fav__body">
        <Skeleton v-if="loading && items.length === 0" variant="rows" :count="8" />

        <div v-else-if="paged.length > 0" class="fav-list">
          <div
            v-for="item in paged"
            :key="item.filePath"
            class="fav-row"
            :class="{ 'fav-row--selected': selected.has(item.filePath) }"
            :role="managing ? 'button' : undefined"
            :tabindex="managing ? 0 : undefined"
            @click="managing ? toggleRow(item.filePath) : undefined"
          >
            <span v-if="managing" class="fav-row__check" aria-hidden="true">
              {{ selected.has(item.filePath) ? '☑' : '☐' }}
            </span>
            <!-- 缩略图列（原版有；本仓 2026-12-09 补 pref.getThumbnail 后接上） -->
            <span class="fav-row__thumb">
              <img
                v-if="thumbOf(item)"
                :src="thumbOf(item)"
                :alt="item.fileName"
                loading="lazy"
                class="fav-row__thumb-img"
              />
              <NIcon v-else size="16" class="fav-row__thumb-empty">
                <AppIcon name="star" />
              </NIcon>
            </span>
            <span class="fav-row__name" :title="item.filePath">{{ item.fileName }}</span>
            <span class="fav-row__kind">{{ kindLabel(kindOf(item)) }}</span>
            <span class="fav-row__size vt-num">{{ formatBytes(item.size) }}</span>
            <NButton
              v-if="varFileNameOf(item)"
              size="tiny"
              secondary
              @click.stop="openDetail(item)"
            >
              {{ t('pages.favorites.detailButton') }}
            </NButton>
          </div>
        </div>

        <EmptyState
          v-else
          :description="!hasRoot ? t('pages.start.noRoot') : t('pages.favorites.empty')"
          :hint="hasRoot ? t('pages.favorites.emptyHint') : t('pages.sweep.needRootHint')"
        >
          <template v-if="!hasRoot" #action>
            <NButton type="primary" @click="$router.push('/resources/libraryDir')">
              {{ t('pages.sweep.goLibrary') }}
            </NButton>
          </template>
        </EmptyState>
      </div>
    </Panel>

    <p v-if="managing" class="fav__hint">{{ t('pages.favorites.deleteHint') }}</p>

    <VarDetailDrawer
      v-model:show="detailOpen"
      :row="detailRow"
      :collections="[]"
      :category-list="detailRow?.categoryList ?? []"
      :dependencies="detailDeps"
      :deps-loading="detailDepsLoading"
      :dependents="detailDependents"
      :thumbnail="detailThumb"
      @update:show="(value: boolean) => (detailOpen = value)"
    />
  </section>
</template>

<style scoped>
.fav {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
}

/* 标题行：标题 + 根下拉 200 + 管理（原版 flex-row gap-16） */
.fav__top {
  display: flex;
  flex: none;
  gap: var(--vt-space-4);
  align-items: center;
  min-width: 0;
}

.fav__root {
  width: 200px;
}

/* 筛选行：200px 多选下拉 + 两个快捷筛选 */
.fav__filters {
  display: flex;
  flex: none;
  gap: 12px;
  align-items: center;
}

.fav__filter-select {
  width: 200px;
}

/* 结果卡：header 12px 16px（总数在左、分页在右） */
.fav__card {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.fav__head {
  display: flex;
  flex: none;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
}

.fav__total {
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-secondary);
}

.fav__jump {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  font-size: var(--vt-font-size-md);
}

.fav__jump-input {
  width: 56px;
}

.fav__head-actions {
  display: flex;
  gap: 12px;
  align-items: center;
}

.fav__body {
  flex: 1;
  min-height: 0;
  padding: 0 16px 12px;
  overflow: auto;
}

.fav-list {
  overflow: hidden;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

/* 行：紧凑、底边分隔、悬停高亮 */
.fav-row {
  display: flex;
  gap: var(--vt-space-3);
  align-items: center;
  padding: 8px var(--vt-space-3);
  border-bottom: 1px solid var(--vt-divider);
  transition: background-color 0.15s ease;
}

.fav-row:last-child {
  border-bottom: none;
}

.fav-row:hover {
  background: var(--vt-bg-hover);
}

.fav-row--selected {
  background: color-mix(in srgb, var(--vt-primary) 12%, transparent);
}

.fav-row__check {
  flex: none;
  font-size: 14px;
  color: var(--vt-primary-text);
}

.fav-row__icon {
  display: flex;
  flex: none;
  align-items: center;
  color: var(--vt-primary-text);
}

/* 缩略图列：24×24，缺图时回落到星标图标 */
.fav-row__thumb {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  overflow: hidden;
  background: var(--vt-bg-hover);
  border-radius: var(--vt-radius-xs);
}

.fav-row__thumb-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.fav-row__thumb-empty {
  color: var(--vt-primary-text);
}

.fav-row__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-family: var(--vt-font-mono);
  font-size: var(--vt-font-size-md);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fav-row__kind {
  flex: none;
  padding: 1px 6px;
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-tertiary);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-sm);
}

.fav-row__size {
  flex-shrink: 0;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.fav__hint {
  flex: none;
  margin: 0;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}
</style>
