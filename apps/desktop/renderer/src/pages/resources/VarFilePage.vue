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
  useMessage,
  type DataTableColumns
} from 'naive-ui'
import PageTitle from '../../components/common/PageTitle.vue'
import Panel from '../../components/common/Panel.vue'
import EmptyState from '../../components/common/EmptyState.vue'
import Skeleton from '../../components/common/Skeleton.vue'
import AppIcon from '../../components/common/AppIcon.vue'
import CollectionPickerModal from '../../components/collection/CollectionPickerModal.vue'
import { useAppStore } from '../../stores/app'
import { api } from '../../api'
import { LruCache } from '../../utils/lru-cache'
import { mapConcurrent } from '../../utils/concurrency'
import { joinRoot } from '../../utils/path'
import type { VarPackageInfo } from '@vamtidy/contracts'
import {
  loadCollections,
  queryPackageDependencies,
  queryPackages,
  type CollectionGroupView,
  type CollectionMembershipResult,
  type CollectionView,
  type LibrarySyncSummary,
  type PackageRecord
} from '../../db/repositories'
import {
  expandDependencyFiles,
  filterVarRows,
  matchPresetDependencies,
  type FavoriteFilter,
  type HiddenFilter
} from '../../utils/var-filter'
import { formatBytes } from '../../utils/format'
import { useColumnWidths } from '../../utils/column-widths'

/**
 * VAR 文件浏览。
 *
 * 数据来自 `PackageDatabase.basePackageTable`（与 1.2.2 同库同表）——进页面先
 * 读索引、再按 mtime 增量同步，**不再现场解析固定 500 个包**（旧实现超过 500
 * 个 VAR 的库会少列，且每次进页都重读 meta.json）。
 *
 * 视觉按 1.2.2 实测 grid-card 重做：卡片网格、圆角 4px、悬停 3D 缩放 +
 * 光泽扫过（原版 shine-sweep 0.6s）、90% 比例缩略图、名称两行截断。
 * 保留表格视图（列宽/省略/tooltip 与原版一致）。
 */

const { t } = useI18n()
const router = useRouter()
const message = useMessage()
const appStore = useAppStore()

const loading = ref(false)
const keyword = ref('')
interface VarRow extends VarPackageInfo {
  parsingStatus: string
}
const packages = ref<VarRow[]>([])
const view = ref<'card' | 'table'>('card')
/** 上次同步摘要：失败包数、删除数等，显示在工具条里（不静默） */
const lastSync = ref<LibrarySyncSummary | null>(null)

function toPackageInfo(record: PackageRecord): VarRow {
  return {
    filePath: record.filePath,
    fileName: record.fileName,
    creator: record.creator,
    packageName: record.packageName,
    version: record.version,
    isLatest: record.isLatest,
    size: record.size,
    mtime: record.mtime,
    contentTypes: record.contentTypes,
    parsingStatus: record.parsingStatus,
    isSymlink: false,
    isAddon: record.filePath.toLowerCase().includes('addonpackages')
  }
}

const filtered = computed(() =>
  filterVarRows(packages.value, {
    keyword: keyword.value,
    dir: dirFilter.value,
    dirOf: relDir,
    collectionItems: activeCollection.value
      ? new Set(activeCollection.value.items)
      : null,
    favoriteFilter: favoriteFilter.value,
    hiddenFilter: hiddenFilter.value,
    abnormalOnly: abnormalOnly.value,
    contentTypes: typeFilter.value,
    favorites: favoriteNames.value,
    hidden: hiddenNames.value
  })
)

// 左侧资源库目录树（原版 varfile 左栏）：按 AddonPackages 下相对目录聚合。
const dirFilter = ref('')
const addonDir = computed(() =>
  appStore.activeGameRoot
    ? `${appStore.activeGameRoot.replace(/[\\/]+$/, '').replace(/\\/g, '/')}/AddonPackages`
    : ''
)

function relDir(filePath: string): string {
  const norm = filePath.replace(/\\/g, '/')
  const base = addonDir.value
  if (!base || !norm.startsWith(`${base}/`)) return ''
  const rest = norm.slice(base.length + 1)
  const idx = rest.lastIndexOf('/')
  return idx === -1 ? '' : rest.slice(0, idx)
}

// 合集筛选与高级筛选（D-24）：只在前端组合纯函数，数据来自 CollectionDatabase
// 与 PackageDatabase，不新增 IPC 通道。
const collections = ref<CollectionView[]>([])
const collectionGroups = ref<CollectionGroupView[]>([])
const collectionFilter = ref('')
const activeCollection = computed(
  () => collections.value.find((collection) => collection.id === collectionFilter.value) ?? null
)
const collectionOptions = computed(() =>
  collections.value.map((collection) => {
    const group = collectionGroups.value.find((item) => item.id === collection.groupId)
    return {
      label: group ? `${group.name} / ${collection.name}` : collection.name,
      value: collection.id
    }
  })
)

const favoriteFilter = ref<FavoriteFilter>('all')
const hiddenFilter = ref<HiddenFilter>('all')
const abnormalOnly = ref(false)
const typeFilter = ref<string[]>([])
const showAdvanced = ref(false)

const typeOptions = computed(() => {
  const types = new Set<string>()
  for (const pkg of packages.value) for (const type of pkg.contentTypes) types.add(type)
  return [...types].sort((a, b) => a.localeCompare(b)).map((type) => ({ label: type, value: type }))
})

const activeFilterCount = computed(
  () =>
    (favoriteFilter.value !== 'all' ? 1 : 0) +
    (hiddenFilter.value !== 'all' ? 1 : 0) +
    (abnormalOnly.value ? 1 : 0) +
    (typeFilter.value.length > 0 ? 1 : 0)
)

const favoriteOptions = computed(() => [
  { label: t('pages.varfile.filters.all'), value: 'all' },
  { label: t('pages.varfile.filters.favoriteOnly'), value: 'favorite' },
  { label: t('pages.varfile.filters.notFavorite'), value: 'notFavorite' }
])

const hiddenOptions = computed(() => [
  { label: t('pages.varfile.filters.all'), value: 'all' },
  { label: t('pages.varfile.filters.hiddenOnly'), value: 'hidden' },
  { label: t('pages.varfile.filters.visible'), value: 'visible' }
])

function clearAdvancedFilters(): void {
  favoriteFilter.value = 'all'
  hiddenFilter.value = 'all'
  abnormalOnly.value = false
  typeFilter.value = []
}

function clearAllFilters(): void {
  clearAdvancedFilters()
  collectionFilter.value = ''
  keyword.value = ''
  dirFilter.value = ''
}

interface DirNode {
  path: string
  name: string
  depth: number
  count: number
}

const dirTree = computed<DirNode[]>(() => {
  const direct = new Map<string, number>()
  for (const p of packages.value) {
    const d = relDir(p.filePath)
    direct.set(d, (direct.get(d) ?? 0) + 1)
  }
  // 累计到各级祖先
  const total = new Map<string, number>()
  for (const [d, n] of direct) {
    if (!d) continue
    const parts = d.split('/')
    for (let i = 1; i <= parts.length; i += 1) {
      const ancestor = parts.slice(0, i).join('/')
      total.set(ancestor, (total.get(ancestor) ?? 0) + n)
    }
  }
  const nodes: DirNode[] = [...total.entries()]
    .map(([path, count]) => ({
      path,
      name: path.split('/').pop() ?? path,
      depth: path.split('/').length - 1,
      count
    }))
    .sort((a, b) => a.path.localeCompare(b.path))
  return nodes
})

/**
 * 缩略图：按需读包内首张图片（`var.getThumbnail`，主进程只读中央目录 +
 * 单个条目，不解包整包）。原版 grid-thumb 每张卡片都有图，这里同样逐张补齐，
 * 缺失时保留占位图标。
 *
 * 缓存是**定长 LRU**（性能计划 P3）。
 *
 * 早期是个只 `set` 从不 `delete` 的裸 `Map`，切库也不清——base64 data URI
 * 比原始字节大约 33%，一个 200 KB 的缩略图在 JS 字符串里约 270 KB，
 * 翻 50 页（1000 个包）就是约 270 MB 常驻。
 *
 * 容量取 6 页（120）：`pageSize` 是 20，往前翻几页回来时还能命中，再多就淘汰。
 * `thumbsVersion` 只是为了让模板依赖变化重渲染（LRU 本身不是响应式对象）。
 */
const THUMB_CAPACITY = 120
const thumbs = new LruCache<string, string>(THUMB_CAPACITY)
const thumbsVersion = ref(0)
const thumbPending = new Set<string>()

function thumbOf(filePath: string): string | undefined {
  // 读一次即可，`thumbsVersion` 变化会触发模板重新求值
  void thumbsVersion.value
  return thumbs.get(filePath)
}

async function loadThumbs(list: VarPackageInfo[]): Promise<void> {
  const pending = list.filter((pkg) => !thumbs.has(pkg.filePath) && !thumbPending.has(pkg.filePath))
  if (pending.length === 0) return
  for (const pkg of pending) thumbPending.add(pkg.filePath)
  // 限并发 4：每张都是一次 zip 条目读取，避免同时打开过多句柄
  await mapConcurrent(pending, 4, async (pkg) => {
    try {
      const res = (await api.var.thumbnail(pkg.filePath)) as { base64: string; mime: string } | null
      if (res) {
        thumbs.set(pkg.filePath, `data:${res.mime};base64,${res.base64}`)
        thumbsVersion.value += 1
      }
    } catch {
      // 单张失败保留占位
    } finally {
      thumbPending.delete(pkg.filePath)
    }
  })
}

/**
 * 收藏状态（alignment-plan A3）。
 *
 * VaM 的 `.fav` 是**空标记文件**（`AddonPackagesFilePrefs/<文件名>.fav`），
 * 存在即已收藏。所以这里只需要一个「文件名集合」，不必读文件内容。
 * 进页面时列一次目录，之后点击即时改集合 + 写盘。
 */
const prefsDir = computed(() =>
  appStore.activeGameRoot ? joinRoot(appStore.activeGameRoot, 'AddonPackagesFilePrefs') : ''
)
const favoriteNames = ref<Set<string>>(new Set())
const hiddenNames = ref<Set<string>>(new Set())

async function loadPrefs(): Promise<void> {
  if (!prefsDir.value) {
    favoriteNames.value = new Set()
    hiddenNames.value = new Set()
    return
  }
  try {
    const list = (await api.pref.allList(prefsDir.value)) as { fileName: string }[]
    const favorites = new Set<string>()
    const hidden = new Set<string>()
    for (const entry of list) {
      const name = entry.fileName
      const lower = name.toLowerCase()
      if (lower.endsWith('.fav')) favorites.add(name.slice(0, -4))
      else if (lower.endsWith('.hide')) hidden.add(name.slice(0, -5))
    }
    favoriteNames.value = favorites
    hiddenNames.value = hidden
  } catch {
    favoriteNames.value = new Set()
    hiddenNames.value = new Set()
  }
}

function isFavorite(pkg: VarPackageInfo): boolean {
  return favoriteNames.value.has(pkg.fileName)
}

async function toggleFavorite(pkg: VarPackageInfo): Promise<void> {
  if (!prefsDir.value) return
  const next = new Set(favoriteNames.value)
  const on = !next.has(pkg.fileName)
  // 先改本地再落盘：星标要立刻响应，写失败时回滚
  if (on) next.add(pkg.fileName)
  else next.delete(pkg.fileName)
  favoriteNames.value = next
  try {
    if (on) await api.pref.set(prefsDir.value, pkg.fileName, 'fav', true)
    else await api.pref.remove(prefsDir.value, pkg.fileName, 'fav')
  } catch (error) {
    const rollback = new Set(favoriteNames.value)
    if (on) rollback.delete(pkg.fileName)
    else rollback.add(pkg.fileName)
    favoriteNames.value = rollback
    message.error(error instanceof Error ? error.message : String(error))
  }
}

/** 选中集：仅当前页的卡片/表格选择（原版勾选后右侧出现批量操作条）。 */
const selected = ref<Set<string>>(new Set())

function toggleSelect(pkg: VarPackageInfo): void {
  const next = new Set(selected.value)
  if (next.has(pkg.fileName)) next.delete(pkg.fileName)
  else next.add(pkg.fileName)
  selected.value = next
}

function toggleAll(): void {
  if (paged.value.every((pkg) => selected.value.has(pkg.fileName))) selected.value = new Set()
  else selected.value = new Set(paged.value.map((pkg) => pkg.fileName))
}

function invertSelection(): void {
  const next = new Set<string>()
  for (const pkg of paged.value) if (!selected.value.has(pkg.fileName)) next.add(pkg.fileName)
  selected.value = next
}

/** 批量加入合集：目标文件用 `fileName`（与 CollectionDatabase 的 varFilename 同口径）。 */
const showCollectionPicker = ref(false)
const collectionTargets = ref<string[]>([])

function openCollectionPicker(): void {
  if (selected.value.size === 0) {
    message.warning(t('pages.collection.selectFirst'))
    return
  }
  collectionTargets.value = [...selected.value]
  showCollectionPicker.value = true
}

function onCollectionAdded(result: CollectionMembershipResult): void {
  if (result.added > 0) selected.value = new Set()
  void refreshCollections()
}

async function refreshCollections(): Promise<void> {
  try {
    const data = await loadCollections()
    collections.value = data.collections
    collectionGroups.value = data.groups
    if (collectionFilter.value && !data.collections.some((item) => item.id === collectionFilter.value)) {
      collectionFilter.value = ''
    }
  } catch {
    // 合集库暂时读不到时不影响 VAR 列表；筛选下拉保持空。
  }
}

/** 从预设文件解析依赖，并选中库内匹配的 VAR（同 base 取最新版本）。 */
const scanningPreset = ref(false)

async function selectFromPreset(): Promise<void> {
  const picked = await api.path.selectFile([
    { name: 'Preset', extensions: ['vap', 'json'] },
    { name: 'All', extensions: ['*'] }
  ])
  if (!picked) return
  scanningPreset.value = true
  let sessionId = ''
  try {
    const begun = await api.capsule.presetDepsBegin([picked])
    sessionId = begun?.sessionId ?? ''
    if (!sessionId) {
      message.error(t('pages.varfile.presetSessionFailed'))
      return
    }
    const result = await api.capsule.presetDepsGet(sessionId, picked)
    const dependencies = result?.dependencies ?? []
    const matched = matchPresetDependencies(dependencies, packages.value)
    selected.value = new Set(matched.files)
    if (matched.files.length === 0) {
      message.warning(t('pages.varfile.presetNoMatch', { n: dependencies.length }))
    } else {
      message.success(
        t('pages.varfile.presetSelected', {
          n: matched.files.length,
          missing: matched.missing.length
        })
      )
    }
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    if (sessionId) await api.capsule.presetDepsEnd(sessionId).catch(() => undefined)
    scanningPreset.value = false
  }
}

/** 导出：复制到用户选择的目录；可选把已索引的依赖闭包一起带上。 */
const showExport = ref(false)
const exportWithDependencies = ref(false)
const exporting = ref(false)

function openExport(): void {
  if (selected.value.size === 0) {
    message.warning(t('pages.varfile.exportEmpty'))
    return
  }
  showExport.value = true
}

async function expandWithDependencies(initial: string[]): Promise<{ files: string[]; missing: number }> {
  return expandDependencyFiles(initial, packages.value, queryPackageDependencies)
}

async function exportSelected(): Promise<void> {
  if (exporting.value || selected.value.size === 0) return
  exporting.value = true
  try {
    const expanded = exportWithDependencies.value
      ? await expandWithDependencies([...selected.value])
      : { files: [...selected.value], missing: 0 }
    const pathByFile = new Map(packages.value.map((pkg) => [pkg.fileName, pkg.filePath]))
    const items = expanded.files
      .map((filename) => ({ from: pathByFile.get(filename), name: filename }))
      .filter((item): item is { from: string; name: string } => Boolean(item.from))
    if (items.length === 0) {
      message.warning(t('pages.varfile.exportNoFiles'))
      return
    }
    const result = (await api.fs.exportFiles(items)) as {
      done: number
      skipped: number
      aborted: boolean
      failed: { path: string; reason: string }[]
    }
    if (result.aborted) {
      message.info(t('pages.varfile.exportCanceled'))
      return
    }
    if (result.done === 0 && result.skipped === 0 && result.failed.length === 0) {
      return
    }
    showExport.value = false
    if (result.failed.length > 0) {
      message.warning(
        t('pages.varfile.exportPartial', {
          done: result.done,
          failed: result.failed.length
        })
      )
    } else if (result.done > 0) {
      message.success(t('pages.varfile.exportDone', { n: result.done }))
    }
    if (expanded.missing > 0) {
      message.warning(t('pages.varfile.exportMissing', { n: expanded.missing }))
    }
    if (result.skipped > 0) {
      message.warning(t('pages.varfile.exportSamePath', { n: result.skipped }))
    }
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    exporting.value = false
  }
}

// 原版底部分页（20/页）。本仓此前一次渲染全部，补分页对齐布局。
const page = ref(1)
const pageSize = ref(20)
const paged = computed(() =>
  filtered.value.slice((page.value - 1) * pageSize.value, page.value * pageSize.value)
)
watch(
  [
    keyword,
    packages,
    dirFilter,
    collectionFilter,
    favoriteFilter,
    hiddenFilter,
    abnormalOnly,
    typeFilter
  ],
  () => {
    page.value = 1
  }
)

// 缩略图按当前页拉取（分页变化即补齐新页）
watch(paged, (list) => void loadThumbs(list), { immediate: true })

// 表格视图不需要缩略图；卡片视图首屏即补齐当前页

// O-5：列宽可拖拽并记忆（原版只给省略号，长包名必须点开）。
const columnWidths = useColumnWidths('vamtidy.varfile.columns')

const columns = computed<DataTableColumns<VarPackageInfo>>(() =>
  columnWidths.applyWidths([
  {
    title: '',
    key: 'select',
    width: 42,
    render: (row) =>
      h(NCheckbox, {
        checked: selected.value.has(row.fileName),
        'aria-label': row.fileName,
        'onUpdate:checked': () => toggleSelect(row)
      })
  },
  {
    title: t('pages.varfile.fileName'),
    key: 'fileName',
    minWidth: 180,
    ellipsis: { tooltip: true }
  },
  {
    title: t('pages.varfile.creator'),
    key: 'creator',
    width: 140,
    minWidth: 80,
    ellipsis: { tooltip: true }
  },
  {
    title: t('pages.varfile.version'),
    key: 'version',
    width: 90,
    minWidth: 70,
    render: (row) => h('span', null, `${row.version}${row.isLatest ? '.latest' : ''}`)
  },
  {
    title: t('pages.varfile.size'),
    key: 'size',
    width: 100,
    minWidth: 70,
    render: (row) => formatBytes(row.size)
  },
  {
    title: t('pages.varfile.contentTypes'),
    key: 'contentTypes',
    width: 160,
    minWidth: 100,
    render: (row) =>
      row.contentTypes.length === 0
        ? null
        : h(
            'div',
            { style: 'display:flex;gap:4px;flex-wrap:wrap' },
            row.contentTypes.slice(0, 2).map((c) => h(NTag, { size: 'tiny' }, { default: () => c }))
          )
  },
  {
    // 表格视图也要能收藏，否则切到表格就找不到入口（A3）
    title: t('pages.varfile.favorite'),
    key: 'favorite',
    width: 72,
    minWidth: 60,
    render: (row) =>
      h(
        NButton,
        {
          quaternary: true,
          circle: true,
          size: 'tiny',
          type: isFavorite(row) ? 'primary' : 'default',
          'aria-pressed': isFavorite(row),
          onClick: (event: MouseEvent) => {
            event.stopPropagation()
            void toggleFavorite(row)
          }
        },
        { icon: () => h(NIcon, { size: 15 }, () => h(AppIcon, { name: 'star' })) }
      )
  }
  ] as DataTableColumns<VarPackageInfo>).map((column) => ({ ...column, resizable: true }))
)

async function scan(force = false): Promise<void> {
  const root = appStore.activeGameRoot
  if (!root) {
    message.warning(t('pages.start.noRoot'))
    return
  }
  loading.value = true
  try {
    // 先渲染已有索引，让首屏不空等（增量同步可能持续数秒）
    packages.value = (await queryPackages(root)).map(toPackageInfo)
    void loadPrefs()
    await appStore.refreshDatabaseCount()
    // 与启动同步共享同一个 Promise：重复进页不会重复解析
    const summary = await appStore.runLibrarySync(force)
    if (!summary) return
    packages.value = (await queryPackages(root)).map(toPackageInfo)
    lastSync.value = summary
    if (summary.failed > 0) {
      message.warning(
        t('pages.varfile.syncPartial', { failed: summary.failed, total: summary.total })
      )
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : String(err))
  } finally {
    loading.value = false
  }
}

/** 进页面就加载：原版是列表页，不该要求用户先点「刷新」。 */
onMounted(() => {
  void refreshCollections()
  if (appStore.activeGameRoot) void scan()
})

/** 切换库根后重新扫描，避免看到上一个库的残留结果。 */
watch(
  () => appStore.activeGameRoot,
  (next, prev) => {
    if (next && next !== prev) {
      packages.value = []
      // 换库必须清缓存：文件名可能重名，留着会串图（性能计划 P3）
      thumbs.clear()
      thumbsVersion.value += 1
      selected.value = new Set()
      void scan()
    }
  }
)
</script>

<template>
  <section class="var-page">
    <PageTitle :title="t('pages.varfile.title')" />

    <div class="var-page__explorer">
      <!-- 资源库目录树（原版左栏 n-card 220px，标题条 + 内部滚动）：点击目录过滤 -->
      <Panel class="var-page__tree" :title="t('pages.varfile.dirTree')">
        <div class="var-page__tree-inner">
          <button
            type="button"
            class="var-page__tree-item"
            :class="{ 'var-page__tree-item--active': dirFilter === '' }"
            @click="dirFilter = ''"
          >
            <span class="var-page__tree-label">{{ t('pages.varfile.allDirs') }}</span>
            <span class="var-page__tree-count vt-num">{{ packages.length }}</span>
          </button>
          <button
            v-for="node in dirTree"
            :key="node.path"
            type="button"
            class="var-page__tree-item"
            :class="{ 'var-page__tree-item--active': dirFilter === node.path }"
            :style="{ paddingLeft: `${10 + node.depth * 14}px` }"
            :title="node.path"
            @click="dirFilter = node.path"
          >
            <span class="var-page__tree-label">{{ node.name }}</span>
            <span class="var-page__tree-count vt-num">{{ node.count }}</span>
          </button>
        </div>
      </Panel>

      <section class="var-page__main">
    <!-- 工具栏面板：原版为两行卡片（搜索/筛选 ······ 全选/反选/视图/刷新） -->
    <Panel class="var-page__toolbar">
      <div class="var-page__toolbar-inner">
        <div class="var-page__toolbar-row">
          <NInput
            v-model:value="keyword"
            :placeholder="t('common.search')"
            :input-props="{ 'aria-label': t('common.search') }"
            clearable
            class="var-page__search"
          >
            <template #prefix><NIcon :size="16"><AppIcon name="search" /></NIcon></template>
          </NInput>
          <NSelect
            v-model:value="collectionFilter"
            size="small"
            clearable
            class="var-page__collection-filter"
            :options="collectionOptions"
            :disabled="collectionOptions.length === 0"
            :placeholder="
              collectionOptions.length === 0
                ? t('pages.varfile.noCollections')
                : t('pages.varfile.filterCollection')
            "
          />
          <NButton
            size="medium"
            :loading="appStore.isSyncing"
            :disabled="!appStore.activeGameRoot"
            @click="scan()"
          >
            {{ t('common.refresh') }}
          </NButton>
          <span v-if="lastSync" class="var-page__sync vt-num" :title="t('pages.varfile.syncSummary', lastSync)">
            {{ t('pages.varfile.syncSummary', lastSync) }}
          </span>
          <div class="var-page__toolbar-spacer" />
          <NButton
            size="small"
            secondary
            :type="activeFilterCount > 0 ? 'primary' : 'default'"
            @click="showAdvanced = true"
          >
            {{
              activeFilterCount > 0
                ? `${t('pages.varfile.advancedFilter')} (${activeFilterCount})`
                : t('pages.varfile.advancedFilter')
            }}
          </NButton>
          <NButton size="small" secondary :loading="scanningPreset" @click="selectFromPreset">
            {{ t('pages.varfile.fromPreset') }}
          </NButton>
          <NButton size="small" secondary :disabled="selected.size === 0" @click="openExport">
            {{ t('pages.varfile.export') }}
          </NButton>
          <NButton
            v-if="activeFilterCount > 0 || collectionFilter || keyword || dirFilter"
            size="small"
            quaternary
            @click="clearAllFilters"
          >
            {{ t('pages.varfile.clearFilters') }}
          </NButton>
          <NButton size="small" :disabled="paged.length === 0" @click="toggleAll">{{ t('common.selectAll') }}</NButton>
          <NButton size="small" :disabled="paged.length === 0" @click="invertSelection">
            {{ t('pages.varfile.invert') }}
          </NButton>
          <NButton
            v-if="selected.size > 0"
            size="small"
            secondary
            @click="openCollectionPicker"
          >
            {{ t('pages.varfile.addToCollection') }}
          </NButton>
          <NButton
            size="small"
            secondary
            :aria-pressed="view === 'table'"
            @click="view = view === 'card' ? 'table' : 'card'"
          >
            {{ t('pages.clothing.tableView') }}
          </NButton>
        </div>
      </div>
    </Panel>

    <Panel class="var-page__body" padded>
      <!-- 首屏加载：骨架网格 -->
      <Skeleton v-if="loading && packages.length === 0" variant="grid" :count="12" />

      <template v-else-if="filtered.length > 0">
        <NDataTable
          v-if="view === 'table'"
          :columns="columns"
          :data="paged"
          :bordered="false"
          :loading="loading"
          size="small"
          :max-height="560"
          virtual-scroll
          @unstable-column-resize="columnWidths.onColumnResize"
        />
        <!-- 卡片网格：原版 grid-card（圆角 4px、90% 缩略图、悬停 3D + 光泽） -->
        <div v-else class="var-grid">
          <article
            v-for="pkg in paged"
            :key="pkg.fileName"
            class="var-card"
            tabindex="0"
            :title="pkg.fileName"
            @click="toggleSelect(pkg)"
          >
            <!-- 原版 grid-checkbox-wrapper：左上角 8px 内边距的勾选框 -->
            <span class="var-card__check">
              <NCheckbox
                :checked="selected.has(pkg.fileName)"
                :aria-label="pkg.fileName"
                @click.stop
                @update:checked="toggleSelect(pkg)"
              />
            </span>
            <div class="var-card__thumb">
              <img
                v-if="thumbOf(pkg.filePath)"
                :src="thumbOf(pkg.filePath)"
                :alt="pkg.packageName"
                loading="lazy"
                class="var-card__thumb-img"
              />
              <span v-else class="var-card__thumb-empty">
                <NIcon size="22"><AppIcon name="cube" /></NIcon>
              </span>
              <span v-if="pkg.isLatest" class="var-card__latest">latest</span>
              <button
                type="button"
                class="var-card__star"
                :class="{ 'var-card__star--on': isFavorite(pkg) }"
                :aria-label="isFavorite(pkg) ? t('pages.varfile.unfavorite') : t('pages.varfile.favorite')"
                :aria-pressed="isFavorite(pkg)"
                @click.stop="toggleFavorite(pkg)"
              >
                <NIcon size="15"><AppIcon name="star" /></NIcon>
              </button>
            </div>
            <!-- 原版 grid-name-container(8px) + grid-name（2 行截断、行高 1.4、min-height 2.8em） -->
            <div class="var-card__name">
              <span class="var-card__creator">{{ pkg.creator }}.</span>{{ pkg.packageName }}<span class="var-card__version">.{{ pkg.version }}</span>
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
        :description="loading ? t('common.loading') : t('pages.varfile.empty')"
        :hint="loading ? undefined : t('pages.varfile.emptyHint')"
      >
        <template v-if="!loading" #action>
          <NButton secondary @click="scan()">{{ t('common.refresh') }}</NButton>
        </template>
      </EmptyState>
    </Panel>

    <div v-if="filtered.length > 0" class="var-page__pager">
      <span v-if="selected.size > 0" class="var-page__pager-total">
        {{ t('pages.varfile.selectedCount', { n: selected.size }) }}
      </span>
      <span class="var-page__pager-total vt-num">{{ filtered.length }}</span>
      <NPagination
        v-model:page="page"
        v-model:page-size="pageSize"
        :item-count="filtered.length"
        :page-sizes="[20, 50, 100]"
        show-size-picker
        size="small"
      />
    </div>
      </section>
    </div>

    <!-- 高级筛选（D-24）：收藏/隐藏/异常/内容类型；条件即时生效 -->
    <NModal
      v-model:show="showAdvanced"
      preset="card"
      :title="t('pages.varfile.filters.title')"
      style="width: 520px"
    >
      <div class="var-filter-form">
        <label class="var-filter-form__field">
          <span>{{ t('pages.varfile.filters.favorite') }}</span>
          <NSelect v-model:value="favoriteFilter" size="small" :options="favoriteOptions" />
        </label>
        <label class="var-filter-form__field">
          <span>{{ t('pages.varfile.filters.hidden') }}</span>
          <NSelect v-model:value="hiddenFilter" size="small" :options="hiddenOptions" />
        </label>
        <label class="var-filter-form__field var-filter-form__field--wide">
          <span>{{ t('pages.varfile.filters.type') }}</span>
          <NSelect
            v-model:value="typeFilter"
            size="small"
            multiple
            clearable
            :options="typeOptions"
            :placeholder="t('pages.varfile.filters.typePlaceholder')"
          />
        </label>
        <NCheckbox v-model:checked="abnormalOnly" class="var-filter-form__wide">
          {{ t('pages.varfile.filters.abnormal') }}
        </NCheckbox>
      </div>
      <template #footer>
        <div class="var-filter-form__footer">
          <NButton text @click="clearAllFilters">{{ t('pages.varfile.filters.clearAll') }}</NButton>
          <div class="var-filter-form__spacer" />
          <NButton size="small" @click="showAdvanced = false">
            {{ t('pages.varfile.filters.done') }}
          </NButton>
        </div>
      </template>
    </NModal>

    <!-- 导出：复制而非移动；可选择把依赖闭包一起带上 -->
    <NModal
      v-model:show="showExport"
      preset="card"
      :title="t('pages.varfile.exportTitle')"
      style="width: 440px"
    >
      <div class="var-export">
        <p class="var-export__summary">
          {{ t('pages.varfile.exportSummary', { n: selected.size }) }}
        </p>
        <NCheckbox v-model:checked="exportWithDependencies">
          {{ t('pages.varfile.exportWithDependencies') }}
        </NCheckbox>
        <p class="var-export__hint">{{ t('pages.varfile.exportHint') }}</p>
      </div>
      <template #footer>
        <div class="var-filter-form__footer">
          <NButton size="small" @click="showExport = false">{{ t('common.cancel') }}</NButton>
          <div class="var-filter-form__spacer" />
          <NButton type="primary" size="small" :loading="exporting" @click="exportSelected">
            {{ t('pages.varfile.exportConfirm') }}
          </NButton>
        </div>
      </template>
    </NModal>

    <CollectionPickerModal
      v-model:show="showCollectionPicker"
      :filenames="collectionTargets"
      @added="onCollectionAdded"
    />
  </section>
</template>

<style scoped>
.var-page__collection-filter {
  width: 180px;
}

.var-filter-form {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--vt-space-3);
}

.var-filter-form__field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-secondary);
}

.var-filter-form__field--wide,
.var-filter-form__wide {
  grid-column: 1 / -1;
}

.var-filter-form__footer {
  display: flex;
  align-items: center;
  gap: var(--vt-space-2);
}

.var-filter-form__spacer {
  flex: 1;
}

.var-export {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
}

.var-export__summary {
  margin: 0;
  font-size: var(--vt-font-size-md);
}

.var-export__hint {
  margin: 0;
  font-size: var(--vt-font-size-xs);
  color: var(--vt-text-tertiary);
}

.var-page {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-4);
  height: 100%;
  min-height: 0;
}

.var-page__explorer {
  display: flex;
  flex: 1;
  gap: var(--vt-space-3);
  min-height: 0;
}

.var-page__tree {
  flex: none;
  width: 220px;
  overflow: auto;
}

.var-page__tree-inner {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: var(--vt-space-3);
}

.var-page__tree-item {
  display: flex;
  gap: var(--vt-space-2);
  align-items: center;
  justify-content: space-between;
  min-height: 30px;
  padding: 0 10px;
  font: inherit;
  color: var(--vt-text-primary);
  text-align: left;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: var(--vt-radius-sm);
  opacity: 0.75;
}

.var-page__tree-item:hover {
  opacity: 1;
  background: var(--vt-bg-hover);
}

.var-page__tree-item--active {
  color: var(--vt-primary-text);
  background: color-mix(in srgb, var(--vt-primary) 13%, transparent);
  opacity: 1;
}

.var-page__tree-label {
  overflow: hidden;
  font-size: var(--vt-font-size-md);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.var-page__tree-count {
  flex-shrink: 0;
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-tertiary);
}

.var-page__tree-item--active .var-page__tree-count {
  color: inherit;
}

.var-page__main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--vt-space-3);
  min-width: 0;
  min-height: 0;
}

.var-page__search {
  width: 260px;
}

.var-page__pager {
  display: flex;
  flex: none;
  gap: var(--vt-space-3);
  align-items: center;
  justify-content: flex-end;
}

.var-page__pager-total {
  font-size: var(--vt-font-size-sm);
  color: var(--vt-text-tertiary);
}

/* 工具栏面板：内容自己给 12px 内边距（原版工具栏卡片为紧凑条） */
.var-page__toolbar {
  flex: none;
}

.var-page__toolbar-inner {
  display: flex;
  flex-direction: column;
  gap: var(--vt-space-3);
  padding: var(--vt-space-3) var(--vt-space-4);
}

.var-page__toolbar-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vt-space-3);
  align-items: center;
}

.var-page__toolbar-spacer {
  flex: 1;
}

/* 索引同步摘要：低调的次要信息，不抢按钮视觉 */
.var-page__sync {
  overflow: hidden;
  font-size: var(--vt-font-size-2xs);
  color: var(--vt-text-tertiary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 内容面板：吃满剩余高度，内部滚动 */
.var-page__body {
  flex: 1;
  overflow: auto;
}

/* 原版 grid-view：n-grid gap 16，772 宽下列宽 134（5 列）；
   用 auto-fill minmax(120px,1fr) 复现同一切分。 */
.var-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
  gap: 16px;
}

/* 原版 grid-card：圆角 4px、无内边距（缩略图贴边）、悬停立体 + 光泽扫过 */
.var-card {
  position: relative;
  overflow: hidden;
  text-align: center;
  cursor: pointer;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-border);
  border-radius: var(--vt-radius-sm);
  transition: transform 0.3s ease, box-shadow 0.3s ease, border-color 0.3s ease;
  transform-style: preserve-3d;
  user-select: none;
}

/* 光泽扫过：原版 ::after（105deg 白色渐变，宽 60%） */
.var-card::after {
  position: absolute;
  top: 0;
  left: -100%;
  z-index: 3;
  width: 60%;
  height: 100%;
  content: '';
  background: linear-gradient(105deg, transparent 20%, rgb(255 255 255 / 15%) 50%, transparent 80%);
  pointer-events: none;
}

.var-card:hover {
  z-index: 1;
  border-color: color-mix(in srgb, var(--vt-primary) 70%, transparent);
  box-shadow: 0 6px 24px color-mix(in srgb, var(--vt-primary) 30%, transparent);
  transform: perspective(800px) scale(1.1) rotateX(10deg);
}

.var-card:hover::after {
  animation: vt-shine-sweep var(--vt-dur-shine) ease forwards;
}

.var-card:focus-visible {
  outline: 2px solid var(--vt-primary);
  outline-offset: 2px;
}

/* 缩略图：padding-top 90%（原版 grid-thumb） */
.var-card__thumb {
  position: relative;
  width: 100%;
  padding-top: 90%;
  overflow: hidden;
  background: #000;
  border-radius: var(--vt-radius-sm);
}

.var-card__thumb-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

/* 原版 grid-card:hover .grid-thumb-img img { filter: brightness(1.1) } */
.var-card:hover .var-card__thumb-img {
  filter: brightness(1.1);
  transition: filter 0.3s ease;
}

.var-card__thumb-empty {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: rgb(255 255 255 / 40%);
}

.var-card__check {
  position: absolute;
  top: 0;
  left: 0;
  z-index: 4;
  padding: 8px;
}

.var-card__latest {
  position: absolute;
  top: 6px;
  right: 6px;
  padding: 0 5px;
  font-size: var(--vt-font-size-xs);
  line-height: 16px;
  color: var(--vt-primary-text);
  background: rgb(0 0 0 / 60%);
  border-radius: var(--vt-radius-sm);
}

/* 收藏星标（alignment-plan A3）：右下角，未收藏时半透明，已收藏主色实心 */
.var-card__star {
  position: absolute;
  right: 6px;
  bottom: 6px;
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: color-mix(in srgb, var(--vt-bg-elevated) 82%, transparent);
  color: var(--vt-text-tertiary);
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.15s, color 0.15s;
}

.var-card:hover .var-card__star,
.var-card:focus-within .var-card__star,
.var-card__star--on {
  opacity: 1;
}

.var-card__star--on {
  color: var(--vt-primary);
}

.var-card__star:focus-visible {
  outline: 2px solid var(--vt-primary);
  outline-offset: 2px;
}

/* 名称：原版 grid-name-container padding 8px + grid-name 两行截断
 * （min-height/max-height 2.8em、行高 1.4）→ 总高 55px */
.var-card__name {
  display: -webkit-box;
  /* 原版 grid-name 39px（2.8em @14px）+ 容器上下 8px = 55px；
     本仓全局 border-box，故把 padding 计入高度 */
  min-height: calc(2.8em + 16px);
  max-height: calc(2.8em + 16px);
  padding: 8px;
  overflow: hidden;
  font-size: var(--vt-font-size-base);
  line-height: 1.4;
  text-align: left;
  word-break: break-all;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
}

/* 原版把「作者.」加粗、版本号后缀以普通字重呈现 */
.var-card__creator {
  font-weight: 700;
}

.var-card__version {
  opacity: 0.75;
}

@media (prefers-reduced-motion: reduce) {
  .var-card {
    transition: none;
  }

  .var-card:hover {
    transform: none;
  }

  .var-card:hover::after {
    animation: none;
  }
}
</style>
