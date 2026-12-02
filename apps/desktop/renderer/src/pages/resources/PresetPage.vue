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
  NModal,
  NPagination,
  NSelect,
  NTag,
  useDialog,
  useMessage,
  type DataTableColumns
} from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import Panel from '../../components/common/Panel.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import Skeleton from '../../components/common/Skeleton.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import DepsMissingPopover from '../../components/preset/DepsMissingPopover.vue'
import { useAppStore } from '../../stores/app'
import { api } from '../../api'
import { mapConcurrent } from '../../utils/concurrency'
import { queryPresets, replacePresets } from '../../db/repositories'
import {
  EXTRA_PRESET_DIRS,
  PRESET_CATEGORIES,
  PRESET_SCAN_DIRS,
  findMissingDependencies,
  minimalScanRoots,
  presetCategoryFromPath,
  type PresetCategory
} from '../../utils/preset-dependencies'
import type { DepParseResult, DependencyScanMode, DependencySession } from '@vamtidy/contracts'
import { formatBytes, formatDate } from '../../utils/format'
import { joinRoot } from '../../utils/path'

/**
 * 我的游戏预设（原版 preset）。
 *
 * 版面按 1.2.2 实测 DOM 重排（2026-11-29）：
 * - 标题行：左 32px 主色下划标题，右侧为库根下拉 +「管理」+ 灰色路径
 *   （与开始页同一套 `header-section`）；
 * - 操作条卡片 106px：第一行搜索胶囊 + 按目录筛选 + 仅看缺失依赖；
 *   第二行「全选 / 反选 / 导出 / 删除」按钮组；
 * - 主体左右分栏：左 200px 预设类型侧栏（全部 + 9 类，各带计数），
 *   右列「信息卡片 / 创建时间 / 已选择 N」工具行 + 卡片网格 + 60/页分页。
 *
 * 类型划分按原版 `presetScanList` 的扫描目录（见 utils/preset-dependencies）。
 * 原版整页为会员功能，本仓本地全量开放（D-03），不出现赞助入口。
 */

const { t } = useI18n()
const router = useRouter()
const message = useMessage()
const dialog = useDialog()
const appStore = useAppStore()

interface PresetRow {
  id: string
  name: string
  category: PresetCategory
  mtime: number
  size: number
  missingDeps: number
  /** O-10：缺失包名清单（最多保留 200 个，超出只计数不展示）。 */
  missingList?: string[]
  depMode?: DependencyScanMode
  depError?: string
  /** 同名 `.jpg` 的 JPEG data URL；`undefined` 表示还没加载。 */
  thumbnail?: string
}

const rows = ref<PresetRow[]>([])
/** O-10：每行最多保留多少缺失包名（再多用户也不会逐个读，只显示总数）。 */
const MAX_MISSING_ROWS = 200
const selectedIds = ref<string[]>([])
const keyword = ref('')
const dirFilter = ref<'all' | PresetCategory>('all')
const onlyMissing = ref(false)
const scanning = ref(false)
/** 导出/删除进行中（按钮 loading）；同时只允许一个。 */
const busy = ref<'export' | 'delete' | null>(null)
const scanned = ref(false)
const view = ref<'card' | 'table'>('card')
const sortDesc = ref(true)

/** O-10：完整缺失清单弹窗（浮层里放不下时点「查看全部」）。 */
const missingDialogRow = ref<PresetRow | null>(null)

function openMissingDialog(row: PresetRow): void {
  missingDialogRow.value = row
}

async function copyMissing(): Promise<void> {
  const row = missingDialogRow.value
  if (!row) return
  try {
    await navigator.clipboard.writeText(row.missingList?.join('\n') ?? '')
    message.success(t('pages.preset.missingCopied', { n: row.missingList?.length ?? 0 }))
  } catch {
    message.error(t('pages.preset.missingCopyFailed'))
  }
}

const CATEGORY_LABEL_KEY: Record<PresetCategory, string> = {
  appearance: 'catAppearance',
  clothing: 'catClothing',
  hair: 'catHair',
  pose: 'catPose',
  morphs: 'catMorphs',
  skin: 'catSkin',
  general: 'catGeneral',
  plugin: 'catPlugins',
  scenePlugin: 'catScenePlugins',
  scene: 'catScene'
}

function categoryLabel(category: PresetCategory): string {
  return t(`pages.preset.${CATEGORY_LABEL_KEY[category]}`)
}

/** 左栏：全部 + 9 类（原版 11 项：多出「全部」与「场景插件」之外的场景分类）。 */
const categories = computed(() => [
  { key: 'all' as const, label: t('pages.preset.typeAll'), count: rows.value.length },
  ...PRESET_CATEGORIES.map((category) => ({
    key: category,
    label: categoryLabel(category),
    count: rows.value.filter((row) => row.category === category).length
  }))
])

const filtered = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  const list = rows.value.filter((row) => {
    if (dirFilter.value !== 'all' && row.category !== dirFilter.value) return false
    if (onlyMissing.value && row.missingDeps === 0) return false
    if (q && !row.name.toLowerCase().includes(q)) return false
    return true
  })
  return sortDesc.value
    ? [...list].sort((a, b) => b.mtime - a.mtime)
    : [...list].sort((a, b) => a.mtime - b.mtime)
})

// 原版底部分页：60/页（另有 20/50/100 可选）
const page = ref(1)
const pageSize = ref(60)
const paged = computed(() =>
  filtered.value.slice((page.value - 1) * pageSize.value, page.value * pageSize.value)
)
watch([keyword, dirFilter, onlyMissing, rows, sortDesc], () => {
  page.value = 1
})

/**
 * 缩略图按当前页懒加载（原版同样在卡片初始化时拉 base64）。
 * 键带上 mtime：文件没变时重扫/切页不重复走 IPC；文件变了自然失效。
 */
const thumbnailCache = new Map<string, string>()
const thumbnailLoading = new Set<string>()

function thumbnailKey(id: string, mtime: number): string {
  return `${id}|${mtime}`
}

function cachedThumbnail(id: string, mtime: number): string | undefined {
  return thumbnailCache.get(thumbnailKey(id, mtime))
}

/** 重扫可能替换行对象；把结果同步给当前同一预设，避免旧请求写进已丢弃的行。 */
function applyThumbnail(row: PresetRow, value: string): void {
  row.thumbnail = value
  const current = rows.value.find(
    (candidate) => candidate.id === row.id && candidate.mtime === row.mtime
  )
  if (current) current.thumbnail = value
}

async function loadPageThumbnails(): Promise<void> {
  if (view.value !== 'card') return
  const pending = paged.value.filter(
    (row) =>
      row.thumbnail === undefined && !thumbnailLoading.has(thumbnailKey(row.id, row.mtime))
  )
  if (pending.length === 0) return
  for (const row of pending) thumbnailLoading.add(thumbnailKey(row.id, row.mtime))
  await mapConcurrent(pending, 4, async (row) => {
    const key = thumbnailKey(row.id, row.mtime)
    try {
      const data = await api.preset.thumbnailBase64(row.id)
      const value = typeof data === 'string' ? data : ''
      thumbnailCache.set(key, value)
      applyThumbnail(row, value)
    } catch {
      // 单张失败不阻塞其它卡片；下次重扫仍会重试。
      applyThumbnail(row, '')
    } finally {
      thumbnailLoading.delete(key)
    }
  })
}

watch([paged, view], () => void loadPageThumbnails(), { immediate: true })

const columns = computed<DataTableColumns<PresetRow>>(() => [
  { type: 'selection' },
  { title: t('pages.preset.colName'), key: 'name', ellipsis: { tooltip: true } },
  {
    title: t('pages.preset.typeLabel'),
    key: 'category',
    width: 120,
    render: (row) => categoryLabel(row.category)
  },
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
            DepsMissingPopover,
            {
              missing: row.missingList ?? [],
              total: row.missingDeps,
              onViewAll: () => openMissingDialog(row)
            }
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

async function filesUnder(dir: string, extensions: string[]): Promise<string[]> {
  const exists = (await api.fs.exists(dir)) as boolean
  if (!exists) return []
  return (await api.fs.getAllFiles(dir, extensions)) as string[]
}

/** 按原版 presetScanList 的目录逐个收集（缺目录时静默跳过）。 */
async function collectPresetFiles(root: string): Promise<string[]> {
  const dirs = [
    ...PRESET_CATEGORIES.flatMap((category) => PRESET_SCAN_DIRS[category]),
    ...EXTRA_PRESET_DIRS
  ]
  // 性能计划 S6：13 个扫描目录里有 8 个同在 Custom/Atom/Person 下，
  // 逐个 getAllFiles 会把同一棵大树走 8 遍。收敛到共同祖先只走 1 遍，
  // 分类仍由 presetCategoryFromPath 按完整路径判定，语义不变。
  const roots = minimalScanRoots(dirs)
  const groups = await Promise.all(
    roots.map((relative) => filesUnder(joinRoot(root, relative), ['.vap', '.json']))
  )
  return [...new Set(groups.flat())]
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
      collectPresetFiles(root),
      filesUnder(joinRoot(root, 'AddonPackages'), ['.var'])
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
    rows.value = details.map(({ file, size, mtime }) => {
      const result = parsed.get(file)
      const missing = result
        ? findMissingDependencies(result.dependencies, installedVarFiles)
        : []
      return {
        id: file,
        name: file.replace(/\\/g, '/').split('/').pop()?.replace(/\.(vap|json)$/i, '') ?? file,
        category: presetCategoryFromPath(file),
        mtime,
        size,
        missingDeps: missing.length,
        missingList: missing.slice(0, MAX_MISSING_ROWS),
        depMode: result?.mode,
        depError: errors.get(file),
        thumbnail: cachedThumbnail(file, mtime)
      }
    })
    scanned.value = true
    // 落 PresetDatabase（与 1.2.2 同库同表）：下次进页面先读索引，
    // 依赖清单已存则离线可算缺口，不必重新解析每个 .vap / .json。
    await replacePresets(
      root,
      rows.value.map((row) => ({
        filepath: row.id,
        filename: row.name,
        gameId: root,
        type: row.category,
        ext: row.id.toLowerCase().endsWith('.vap') ? 'vap' : 'json',
        packages_count: 0,
        created_at: row.mtime,
        modified_at: row.mtime,
        dependencies_loaded: !row.depError,
        dependencies: parsed.get(row.id)?.dependencies ?? []
      }))
    ).catch(() => undefined)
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

/**
 * 先用索引里已有的行渲染首屏（`PresetDatabase.basePresetTable`），再后台重扫。
 * 大库有上千个预设时，避免每次进页面都是长时间空白。
 */
async function hydrateFromIndex(): Promise<void> {
  const root = appStore.activeGameRoot
  if (!root || rows.value.length > 0) return
  try {
    const indexed = await queryPresets(root)
    if (indexed.length === 0 || rows.value.length > 0) return
    rows.value = indexed.map((row) => ({
      id: row.filepath,
      name: row.filename,
      category: row.type as PresetCategory,
      mtime: row.modified_at,
      size: 0,
      missingDeps: 0,
      depMode: undefined,
      depError: row.dependencies_loaded ? undefined : t('pages.preset.depsError'),
      thumbnail: cachedThumbnail(row.filepath, row.modified_at)
    }))
  } catch {
    // 索引不可用就等重扫结果
  }
}

onMounted(() => {
  if (!appStore.activeGameRoot) return
  void hydrateFromIndex().then(() => rescan())
})

watch(
  () => appStore.activeGameRoot,
  (next, previous) => {
    rows.value = []
    selectedIds.value = []
    scanned.value = false
    thumbnailCache.clear()
    if (next && next !== previous) void hydrateFromIndex().then(() => rescan())
  }
)

function onSelectionChange(keys: (string | number)[]): void {
  selectedIds.value = keys.map(String)
}

function toggleAll(): void {
  selectedIds.value =
    selectedIds.value.length === paged.value.length ? [] : paged.value.map((row) => row.id)
}

/** 选中行的文件路径（`PresetRow.id` 就是 filepath）。 */
function selectedPaths(): string[] {
  const selected = new Set(selectedIds.value)
  return rows.value.filter((row) => selected.has(row.id)).map((row) => row.id)
}

/**
 * 导出所选预设（alignment-plan A2）。
 *
 * 回归：这两个按钮此前**连 `@click` 都没有**，是纯装饰。
 * 现在：选目录 → `preset.copy`（保留同名缩略图）→ 结果提示。
 */
async function exportSelected(): Promise<void> {
  const paths = selectedPaths()
  if (paths.length === 0) return
  busy.value = 'export'
  try {
    const targetDir = await api.preset.copyWithDialog()
    if (!targetDir) return
    const result = await api.preset.copy(paths, targetDir)
    if (result.failed > 0) {
      message.warning(t('pages.preset.exportPartial', { copied: result.copied, failed: result.failed }))
    } else {
      message.success(t('pages.preset.exportDone', { n: result.copied }))
    }
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    busy.value = null
  }
}

/** 删除所选预设：二次确认后调主进程（过库根守卫），成功则从列表移除。 */
function deleteSelected(): void {
  const paths = selectedPaths()
  if (paths.length === 0) return
  dialog.warning({
    title: t('pages.preset.deletePreset'),
    content: t('pages.preset.deleteConfirm', { n: paths.length }),
    positiveText: t('common.delete'),
    negativeText: t('common.cancel'),
    autoFocus: false,
    onPositiveClick: async () => {
      busy.value = 'delete'
      try {
        const result = await api.preset.delete(paths)
        if (!result) {
          message.error(t('pages.preset.deleteFailed'))
          return false
        }
        const removed = new Set(paths)
        rows.value = rows.value.filter((row) => !removed.has(row.id))
        selectedIds.value = []
        if (result.deleted < result.total) {
          message.warning(
            t('pages.preset.deletePartial', { deleted: result.deleted, total: result.total })
          )
        } else {
          message.success(t('pages.preset.deleteDone', { n: result.deleted }))
        }
        return true
      } catch (error) {
        message.error(error instanceof Error ? error.message : String(error))
        return false
      } finally {
        busy.value = null
      }
    }
  })
}

function invertSelection(): void {
  const current = new Set(selectedIds.value)
  selectedIds.value = paged.value.filter((row) => !current.has(row.id)).map((row) => row.id)
}

function rootName(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean)
  return parts[parts.length - 1] ?? path
}

const rootOptions = computed(() =>
  appStore.gameRoots.map((path) => ({ label: rootName(path), value: path }))
)

async function openRoot(): Promise<void> {
  if (!appStore.activeGameRoot) return
  await api.path.openFolder(appStore.activeGameRoot)
}
</script>

<template>
  <div class="preset">
    <!-- 标题行：标题 + 库根下拉 + 管理 + 路径（原版 header-section） -->
    <header class="preset__top">
      <PageTitle :title="t('pages.preset.title')" />
      <div class="preset__rootbar">
        <NSelect
          v-model:value="appStore.activeGameRoot"
          class="preset__root-select"
          :options="rootOptions"
          :placeholder="t('pages.start.noRoot')"
          :disabled="rootOptions.length === 0"
          @update:value="(value: string) => appStore.setActiveRoot(value)"
        />
        <NButton size="small" @click="router.push('/resources/libraryDir')">
          {{ t('pages.start.manage') }}
        </NButton>
        <span class="preset__root-path" @click="openRoot">
          {{ appStore.activeGameRoot || t('pages.start.noRoot') }}
        </span>
      </div>
    </header>

    <!-- 操作条卡片：搜索 / 按目录筛选 / 仅看缺失 ······ 全选 反选 导出 删除 -->
    <Panel class="preset__actions">
      <div class="preset__actions-inner preset__toolbar">
        <div class="preset__actions-row">
          <NInput
            v-model:value="keyword"
            :placeholder="t('pages.preset.searchPlaceholder')"
            :input-props="{ 'aria-label': t('pages.preset.searchPlaceholder') }"
            clearable
            class="preset__search"
          >
            <template #prefix>
              <NIcon :size="16"><AppIcon name="search" /></NIcon>
            </template>
          </NInput>
          <NSelect
            v-model:value="dirFilter"
            class="preset__dir-filter"
            :options="[
              { label: t('pages.preset.filterAllDirs'), value: 'all' },
              ...PRESET_CATEGORIES.map((category) => ({
                label: categoryLabel(category),
                value: category
              }))
            ]"
          />
          <NCheckbox v-model:checked="onlyMissing" class="preset__only-missing">
            {{ t('pages.preset.onlyMissing') }}
          </NCheckbox>
        </div>

        <div class="preset__actions-row">
          <NCheckbox
            class="preset__select-all"
            :checked="paged.length > 0 && selectedIds.length === paged.length"
            :disabled="paged.length === 0"
            @update:checked="toggleAll"
          >
            {{ t('pages.preset.selectAll') }}
          </NCheckbox>
          <NButton size="small" :disabled="paged.length === 0" @click="invertSelection">
            {{ t('pages.preset.invertSelection') }}
          </NButton>
          <NButton
            size="small"
            :loading="busy === 'export'"
            :disabled="selectedIds.length === 0"
            @click="exportSelected"
          >
            {{ t('pages.preset.export') }}
          </NButton>
          <NButton
            size="small"
            type="error"
            secondary
            :loading="busy === 'delete'"
            :disabled="selectedIds.length === 0"
            @click="deleteSelected"
          >
            {{ t('pages.preset.deletePreset') }}
          </NButton>
          <div class="preset__spacer" />
          <NButton
            size="small"
            :aria-pressed="view === 'table'"
            @click="view = view === 'card' ? 'table' : 'card'"
          >
            {{ t('pages.clothing.tableView') }}
          </NButton>
          <NButton
            class="preset__rescan"
            size="small"
            :loading="scanning"
            :disabled="!appStore.activeGameRoot"
            @click="rescan"
          >
            {{ t('pages.preset.scan') }}
          </NButton>
        </div>
      </div>
    </Panel>

    <div class="preset__workbench">
      <!-- 类型侧栏：原版 200px、type-item 38px -->
      <Panel class="preset__sidebar">
        <div class="preset__sidebar-inner">
          <div class="preset__sidebar-head">
            <span class="preset__sidebar-title">{{ t('pages.preset.typeLabel') }}</span>
            <NButton size="tiny" quaternary @click="dirFilter = 'all'">
              {{ t('pages.preset.typeAll') }}
            </NButton>
          </div>
          <div class="preset__type-list">
            <button
              v-for="cat in categories"
              :key="cat.key"
              type="button"
              class="preset__type-item"
              :class="{ 'preset__type-item--active': dirFilter === cat.key }"
              @click="dirFilter = cat.key"
            >
              <span class="preset__type-label">{{ cat.label }}</span>
              <span class="preset__type-count vt-num">{{ cat.count }}</span>
            </button>
          </div>
        </div>
      </Panel>

      <!-- 主区 -->
      <section class="preset__main">
        <div class="preset__meta-row">
          <span class="preset__meta">{{ t('pages.preset.infoCard') }}</span>
          <span class="preset__meta-sep">·</span>
          <button type="button" class="preset__sort" @click="sortDesc = !sortDesc">
            {{ t('pages.preset.sortCreated') }} {{ sortDesc ? '↓' : '↑' }}
          </button>
          <span class="preset__meta-sep">·</span>
          <span class="preset__meta">
            {{ t('pages.preset.selectedCount', { n: selectedIds.length }) }}
          </span>
          <span class="preset__meta-sep">·</span>
          <span class="preset__meta vt-num">{{ t('pages.preset.totalCount', { n: filtered.length }) }}</span>
        </div>

        <Panel class="preset__body" padded>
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
            <!-- 预设卡片网格：6 / 5 / 4 三级断点 -->
            <div v-else class="preset__grid">
              <article
                v-for="item in paged"
                :key="item.id"
                class="preset__card"
                tabindex="0"
              >
                <div class="preset__thumb">
                  <img
                    v-if="item.thumbnail"
                    class="preset__thumb-img"
                    :src="item.thumbnail"
                    :alt="item.name"
                    draggable="false"
                  />
                  <span v-else class="preset__thumb-empty">
                    <NIcon size="22"><AppIcon name="preset" /></NIcon>
                  </span>
                  <span class="preset__thumb-type">{{ categoryLabel(item.category) }}</span>
                </div>
                <div class="preset__card-meta">
                  <span class="preset__card-name">{{ item.name }}</span>
                  <span class="preset__card-detail">
                    <DepsMissingPopover
                      v-if="item.missingDeps > 0"
                      class="preset__card-warn"
                      :missing="item.missingList ?? []"
                      :total="item.missingDeps"
                      @view-all="openMissingDialog(item)"
                    />
                    <span v-else-if="item.depError" class="preset__card-warn" :title="item.depError">
                      {{ t('pages.preset.depsError') }}
                    </span>
                    <span v-else-if="item.depMode === 'off'">{{ t('pages.preset.depsOff') }}</span>
                    <span v-else>
                      {{ t('pages.preset.deps') }} {{ t('pages.preset.depsOk') }}
                    </span>
                    <span class="preset__meta-sep">|</span>
                    <span>{{ formatDate(item.mtime) }}</span>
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
              :page-sizes="[20, 50, 60, 100]"
              show-size-picker
              size="small"
              class="preset__pager"
            />
          </div>
        </Panel>
      </section>
    </div>

    <!-- O-10：完整缺失依赖清单（浮层放不下时从这里看全） -->
    <NModal
      :show="missingDialogRow !== null"
      preset="card"
      :title="t('pages.preset.missingDialogTitle')"
      style="width: 520px"
      @update:show="(value: boolean) => { if (!value) missingDialogRow = null }"
    >
      <template v-if="missingDialogRow">
        <p class="preset__missing-name" :title="missingDialogRow.id">{{ missingDialogRow.name }}</p>
        <p class="preset__missing-count">
          {{ t('pages.preset.missingTitle', { n: missingDialogRow.missingDeps }) }}
        </p>
        <ul class="preset__missing-list">
          <li v-for="name in missingDialogRow.missingList ?? []" :key="name">{{ name }}</li>
        </ul>
        <p v-if="missingDialogRow.missingDeps > (missingDialogRow.missingList?.length ?? 0)" class="preset__missing-more">
          {{
            t('pages.preset.missingMore', {
              n: missingDialogRow.missingDeps - (missingDialogRow.missingList?.length ?? 0)
            })
          }}
        </p>
      </template>
      <template #footer>
        <div class="preset__missing-footer">
          <NButton size="small" @click="missingDialogRow = null">{{ t('common.close') }}</NButton>
          <NButton size="small" type="primary" @click="copyMissing">
            {{ t('pages.preset.missingCopy') }}
          </NButton>
        </div>
      </template>
    </NModal>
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

/* 标题行：原版 header-section，左标题右库根控件 */
.preset__top {
  display: flex;
  flex: none;
  gap: var(--vt-space-4);
  align-items: center;
  min-width: 0;
}

.preset__rootbar {
  display: flex;
  flex: 1;
  gap: var(--vt-space-3);
  align-items: center;
  min-width: 0;
}

.preset__root-select {
  flex: none;
  width: 200px;
}

.preset__root-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
  opacity: 0.5;
  transition: opacity 0.2s ease-out;
}

.preset__root-path:hover {
  opacity: 0.8;
}

/* 操作条：卡片内 12px 16px 内边距、两行、行间距 12px */
.preset__actions {
  flex: none;
}

.preset__actions-inner {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
  padding: var(--vt-space-3) var(--vt-space-4);
}

.preset__actions-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-3);
  align-items: center;
}

/* 原版预设搜索框：胶囊圆角 16px、宽 280px */
.preset__search {
  width: 280px;
  max-width: 100%;
}

.preset__search :deep(.n-input) {
  border-radius: var(--vt-radius-pill);
}

.preset__dir-filter {
  width: 180px;
}

.preset__spacer {
  flex: 1;
}

/* 工作台：横向 flex、gap 20px（原版 preset-manage-flex） */
.preset__workbench {
  display: flex;
  flex: 1;
  gap: var(--vt-space-4-5);
  min-height: 0;
}

/* 类型侧栏：原版 200px，独立卡片、内部滚动 */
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

.preset__sidebar-head {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  justify-content: space-between;
  margin-bottom: var(--vt-space-1);
}

.preset__sidebar-title {
  font-size: var(--vt-font-size-lg);
  font-weight: 500;
  color: var(--vt-text-primary);
}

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
  font-size: var(--vt-font-size-base);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preset__type-count {
  flex-shrink: 0;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

.preset__type-item--active .preset__type-count {
  color: inherit;
}

.preset__main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-3);
  min-width: 0;
  min-height: 0;
}

/* 工具行：信息卡片 · 创建时间 ↓ · 已选择 N · N 条 */
.preset__meta-row {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  gap: var(--vt-space-2);
  align-items: center;
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-primary);
  opacity: 0.72;
}

.preset__sort {
  padding: 0;
  font: inherit;
  color: inherit;
  cursor: pointer;
  background: transparent;
  border: 0;
}

.preset__meta-sep {
  opacity: 0.5;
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

.preset__thumb-img {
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
  font-size: var(--vt-font-size-base);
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

.preset__card-ok {
  color: var(--vt-success);
  opacity: 1;
}

/* O-10：缺失清单弹窗 */
.preset__missing-name {
  margin: 0;
  overflow: hidden;
  font-size: var(--vt-font-size-lg);
  font-weight: 600;
  color: var(--vt-text-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preset__missing-count {
  margin: 4px 0 var(--vt-space-3);
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-secondary);
}

.preset__missing-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 320px;
  margin: 0;
  padding: var(--vt-space-2) var(--vt-space-3);
  overflow: auto;
  font-family: var(--vt-font-mono, ui-monospace, monospace);
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-secondary);
  list-style: none;
  background: var(--vt-bg-2);
  border: 1px solid var(--vt-border-1);
  border-radius: var(--vt-radius-md);
}

.preset__missing-more {
  margin: var(--vt-space-2) 0 0;
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-tertiary);
}

.preset__missing-footer {
  display: flex;
  gap: var(--vt-space-2);
  justify-content: flex-end;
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
  font-size: var(--vt-font-size-base);
  color: var(--vt-text-secondary);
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
